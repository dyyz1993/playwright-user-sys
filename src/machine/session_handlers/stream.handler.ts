import * as crypto from 'crypto';
import { WebSocket } from 'ws';
import { browserService, SessionConfig } from '../browser.service.js';
import { Page, CDPSession } from 'puppeteer-core';
import { logger } from '@shared/utils/logger.js';
import { clampScreenshotSize } from '../utils/screenshot-size.js';
import { safeSendWithCallback } from '../../utils/ws-backpressure.js';
import { WS_EVENT_SESSION_ENDED } from './ws-events.constants.js';
import { hasPendingRemoteDialog } from './events-dialog.js';

const WS_FRAME_LOW_WATERMARK = 256 * 1024;

function shortId(): string {
  return crypto.randomUUID().slice(0, 8);
}

interface StartScreencastParams {
  format?: 'jpeg' | 'png';
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
  everyNthFrame?: number;
}

interface StreamInfo {
  ws: WebSocket;
  page: Page;
  sessionId: string;
  connectionId: string;
  cdpSession: CDPSession | null;
  isActive: boolean;
  useCdpScreencast: boolean;
  timerId: NodeJS.Timeout | null;
  starvationTimer: NodeJS.Timeout | null;
  backpressureTimer: NodeJS.Timeout | null;
  pendingFrameAckId: number | null;
  droppedFrameCount: number;
  currentFps: number;
  recoveringFrame: boolean;
  recoveryFailures: number;
  lastScreenshotHash: string;
  config: StreamConfig;
  frameCount: number;
  sentBytes: number;
  clientStats: StreamClientStats | null;
  lastAdaptAt: number;
  adaptationDownStreak: number;
  adaptationUpStreak: number;
  resolutionStep: number;
  baselineEveryNthFrame: number;
  startTime: number;
  lastFrameTime: number;
  /** 云端会话（经 CDP 连第三方云浏览器）：起点码率更低，自适应回升也压在这一档 */
  remote: boolean;
}

interface StreamConfig {
  format: 'webp' | 'jpeg';
  quality: number;
  maxWidth: number;
  maxHeight: number;
  everyNthFrame: number;
  clip: { x: number; y: number; width: number; height: number } | null;
}

const DEFAULT_STREAM_CONFIG: StreamConfig = {
  format: 'webp',
  quality: 60,
  maxWidth: 1280,
  maxHeight: 800,
  everyNthFrame: 1,
  clip: null,
};

/**
 * 云端会话的起点：到网关的下行链路慢（实测 3~9 KB/s），起点码率更低
 * （实测 jpeg 40、最宽 640 帧数最多，取稍高一档的 40 / 1024x640 保清晰度）。
 * 自适应回升的上限也压在这一档：客户端报上来的统计看不到「远端浏览器 → 网关」这一段的拥塞
 */
const REMOTE_STREAM_CONFIG: StreamConfig = {
  format: 'webp',
  quality: 40,
  maxWidth: 1024,
  maxHeight: 640,
  everyNthFrame: 1,
  clip: null,
};

const MAX_STREAM_QUALITY = 60;
/** 云端会话的质量上限：自适应往回升时不越过它（不升回 60） */
const REMOTE_MAX_STREAM_QUALITY = 40;

/** 分辨率阶梯（下标即 resolutionStep）：本地从 0（1280）起步，云端起步就压在中间一档 */
const STREAM_RESOLUTIONS = [
  { width: 1280, height: 800 },
  { width: 1024, height: 640 },
  { width: 864, height: 540 },
];
/** 自适应回升时允许的最低 resolutionStep：本地可以回 0（1280），云端最多回到 1（1024，不回 1280） */
const LOCAL_MIN_RESOLUTION_STEP = 0;
const REMOTE_MIN_RESOLUTION_STEP = 1;

interface StreamClientStats {
  fps: number;
  kbps: number;
  renderMs: number;
  bufferedBytes: number;
  receivedAt: number;
}

const activeStreams = new Map<WebSocket, StreamInfo>();

function buildStreamConfig(sessionConfig: SessionConfig | null, isRemoteSession: boolean): StreamConfig {
  const fps = sessionConfig?.fps ?? 30;
  return {
    ...(isRemoteSession ? REMOTE_STREAM_CONFIG : DEFAULT_STREAM_CONFIG),
    everyNthFrame: Math.max(1, Math.round(30 / fps)),
    clip: sessionConfig?.clip ?? null,
  };
}

async function acknowledgeFrame(cdpSession: CDPSession, streamInfo: StreamInfo, frameSessionId: number): Promise<void> {
  streamInfo.pendingFrameAckId = null;
  try {
    await cdpSession.send('Page.screencastFrameAck', { sessionId: frameSessionId });
  } catch {
    /* the page may already have navigated or closed */
  }
}

function resumeHeldFrameAck(cdpSession: CDPSession, streamInfo: StreamInfo): void {
  if (streamInfo.backpressureTimer || streamInfo.pendingFrameAckId === null) return;

  streamInfo.backpressureTimer = setInterval(() => {
    const frameSessionId = streamInfo.pendingFrameAckId;
    if (frameSessionId === null) {
      if (streamInfo.backpressureTimer) clearInterval(streamInfo.backpressureTimer);
      streamInfo.backpressureTimer = null;
      return;
    }

    if (wsClosed(streamInfo.ws) || streamInfo.ws.bufferedAmount < WS_FRAME_LOW_WATERMARK) {
      if (streamInfo.backpressureTimer) clearInterval(streamInfo.backpressureTimer);
      streamInfo.backpressureTimer = null;
      void acknowledgeFrame(cdpSession, streamInfo, frameSessionId);
    }
  }, 50);
}

function wsClosed(ws: WebSocket): boolean {
  return ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING;
}

async function stopCdpScreencast(streamInfo: StreamInfo): Promise<void> {
  if (!streamInfo.cdpSession) return;

  try {
    await streamInfo.cdpSession.send('Page.stopScreencast');
  } catch {
    /* stop may fail after navigation or target closure */
  }
  try {
    await streamInfo.cdpSession.detach();
  } catch {
    /* detach may fail when the session is already gone */
  }
  streamInfo.cdpSession = null;
}

// --- CDP Screencast 推流（主方案）---
async function startCdpScreencast(streamInfo: StreamInfo): Promise<void> {
  const { ws, page, sessionId } = streamInfo;

  try {
    const streamSocket = (ws as unknown as { _socket?: { setNoDelay(enabled: boolean): void } })._socket;
    streamSocket?.setNoDelay(true);
    await waitForPageReady(page, sessionId);

    const cdpSession = await page.createCDPSession();
    streamInfo.cdpSession = cdpSession;

    cdpSession.on('Page.screencastFrame', async (event: { data: string; sessionId: number; metadata: unknown }) => {
      if (!streamInfo.isActive || ws.readyState !== WebSocket.OPEN) {
        try {
          await cdpSession.send('Page.screencastFrameAck', { sessionId: event.sessionId });
        } catch {
          /* ack failure is non-critical */
        }
        return;
      }

      try {
        const targetFps = Math.max(1, Math.round(30 / streamInfo.config.everyNthFrame));
        const elapsedSinceFrame = Date.now() - streamInfo.lastFrameTime;
        if (streamInfo.frameCount > 0 && elapsedSinceFrame + 5 < 1000 / targetFps) {
          await cdpSession.send('Page.screencastFrameAck', { sessionId: event.sessionId });
          return;
        }

        const buffer = Buffer.from(event.data, 'base64');
        const sent = safeSendWithCallback(ws, buffer, { binary: true }, (err) => {
          if (err) {
            logger.warn('CDP frame send failed', {
              sessionId,
              error: err.message,
            });
          }
          void acknowledgeFrame(cdpSession, streamInfo, event.sessionId);
        });

        if (sent) {
          streamInfo.frameCount++;
          streamInfo.sentBytes += buffer.byteLength;
          streamInfo.lastFrameTime = Date.now();
        } else {
          streamInfo.droppedFrameCount++;
          streamInfo.pendingFrameAckId = event.sessionId;
          resumeHeldFrameAck(cdpSession, streamInfo);
        }
      } catch (err: unknown) {
        logger.error('CDP frame send failed', {
          sessionId,
          error: (err as Error).message,
        });
        try {
          await cdpSession.send('Page.screencastFrameAck', { sessionId: event.sessionId });
        } catch {
          /* ack failure is non-critical */
        }
      }
    });

    cdpSession.on('disconnected', () => {
      logger.warn('CDP session disconnected', { sessionId });
      if (streamInfo.isActive && streamInfo.useCdpScreencast) {
        streamInfo.useCdpScreencast = false;
        startScreenshotLoop(streamInfo);
      }
    });

    const config = streamInfo.config;
    await cdpSession.send('Page.startScreencast', {
      format: config.format as 'jpeg' | 'png' | 'webp',
      quality: config.quality,
      maxWidth: config.maxWidth,
      maxHeight: config.maxHeight,
      everyNthFrame: config.everyNthFrame,
    } as StartScreencastParams);

    streamInfo.isActive = true;
    streamInfo.useCdpScreencast = true;
    streamInfo.startTime = Date.now();
    streamInfo.frameCount = 0;

    logger.info('CDP Screencast started', { sessionId, config });

    await captureAndSend(ws, page, sessionId, streamInfo.connectionId);
    streamInfo.lastFrameTime = Date.now();

    if (streamInfo.starvationTimer) {
      clearInterval(streamInfo.starvationTimer);
      streamInfo.starvationTimer = null;
    }
    streamInfo.lastFrameTime = Date.now();
    streamInfo.starvationTimer = setInterval(() => {
      if (!streamInfo.isActive) {
        clearInterval(streamInfo.starvationTimer!);
        streamInfo.starvationTimer = null;
        return;
      }
      const elapsed = Date.now() - streamInfo.lastFrameTime;
      if (
        elapsed > 1000 &&
        ws.bufferedAmount < WS_FRAME_LOW_WATERMARK &&
        streamInfo.useCdpScreencast &&
        !hasPendingRemoteDialog(sessionId)
      ) {
        void recoverMissingFrame(streamInfo);
      }
    }, 500);
  } catch (err: unknown) {
    logger.error('CDP Screencast start failed, falling back to screenshot loop', {
      sessionId,
      error: (err as Error).message,
    });
    streamInfo.useCdpScreencast = false;
    startScreenshotLoop(streamInfo);
  }
}

async function restartCdpScreencast(streamInfo: StreamInfo, reason: string): Promise<void> {
  if (!streamInfo.cdpSession || !streamInfo.useCdpScreencast) return;

  try {
    await streamInfo.cdpSession.send('Page.stopScreencast');
  } catch {
    /* stop may fail if already stopped */
  }

  const config = streamInfo.config;
  try {
    await streamInfo.cdpSession.send('Page.startScreencast', {
      format: config.format as 'jpeg' | 'png' | 'webp',
      quality: config.quality,
      maxWidth: config.maxWidth,
      maxHeight: config.maxHeight,
      everyNthFrame: config.everyNthFrame,
    } as StartScreencastParams);
    logger.info('CDP Screencast restarted with new config', {
      sessionId: streamInfo.sessionId,
      reason,
      config,
    });
  } catch (err: unknown) {
    logger.error('CDP Screencast restart failed', {
      sessionId: streamInfo.sessionId,
      error: (err as Error).message,
    });
    streamInfo.useCdpScreencast = false;
    startScreenshotLoop(streamInfo);
  }
}

// --- page.screenshot 回退方案 ---
async function captureAndSend(ws: WebSocket, page: Page, sessionId: string, connId: string): Promise<boolean> {
  const cid = { connectionId: connId, sessionId };
  if (ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    if (page.isClosed()) {
      const pages = await page.browser().pages();
      const activePage = pages.find((candidate: Page) => !candidate.isClosed());
      if (!activePage) return false;
      page = activePage;
      const streamInfo = activeStreams.get(ws);
      if (streamInfo) streamInfo.page = activePage;
    }
    const currentConfig = browserService.getSessionConfig(sessionId);
    const viewport = page.viewport();
    let clip = currentConfig?.clip;

    if (!clip && viewport) {
      const clamped = clampScreenshotSize(viewport.width, viewport.height);
      if (clamped.width !== viewport.width || clamped.height !== viewport.height) {
        clip = { x: 0, y: 0, width: clamped.width, height: clamped.height };
      }
    }

    const screenshotBuffer = await page.screenshot({
      type: 'jpeg',
      quality: activeStreams.get(ws)?.config.quality ?? 60,
      encoding: 'binary',
      clip: clip ?? undefined,
    });

    const screenshotHash = crypto.createHash('sha256').update(screenshotBuffer).digest('hex');
    const streamInfo = activeStreams.get(ws);
    if (streamInfo && screenshotHash === streamInfo.lastScreenshotHash) {
      return true;
    }
    if (streamInfo) {
      streamInfo.lastScreenshotHash = screenshotHash;
    }

    if (ws.readyState === WebSocket.OPEN) {
      safeSendWithCallback(ws, Buffer.from(screenshotBuffer), { binary: true }, (err) => {
        if (err) {
          logger.error(`Screenshot send failed:`, { ...cid, error: err.message });
        }
      });
    }
    return true;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('Target closed') || msg.includes('Session closed')) {
      logger.warn(`Page/session closed. Stopping.`, cid);
      sendSessionEndedMessage(ws, 'browser_closed');
    } else if (msg.includes('WebSocket is not open')) {
      logger.warn(`WebSocket closed.`, cid);
    } else if (msg.includes('Not attached') || msg.includes('Target closed')) {
      logger.warn(`Page not attached, attempting recovery`, cid);
    } else {
      logger.error(`Screenshot error:`, { ...cid, error: msg });
    }
    return false;
  }
}

function handleStreamStats(streamInfo: StreamInfo, rawStats: Record<string, unknown>): void {
  const fps = Number(rawStats.fps);
  const kbps = Number(rawStats.kbps);
  const renderMs = Number(rawStats.renderMs);
  const bufferedBytes = Number(rawStats.bufferedBytes ?? streamInfo.ws.bufferedAmount);
  if (![fps, kbps, renderMs, bufferedBytes].every(Number.isFinite)) return;

  streamInfo.clientStats = {
    fps,
    kbps,
    renderMs,
    bufferedBytes,
    receivedAt: Date.now(),
  };
  streamInfo.sentBytes = 0;
  adaptStreamQuality(streamInfo);
}

function adaptStreamQuality(streamInfo: StreamInfo): void {
  const now = Date.now();
  if (now - streamInfo.lastAdaptAt < 4000 || !streamInfo.clientStats) return;

  const stats = streamInfo.clientStats;
  const bufferPoor = stats.bufferedBytes > 256 * 1024;
  const poor = stats.fps > 0 && bufferPoor;
  const good = stats.fps > 0 && stats.bufferedBytes < 64 * 1024 && stats.renderMs < 40;

  if (!poor && !good) return;

  let changed = false;
  if (poor) {
    streamInfo.adaptationUpStreak = 0;
    streamInfo.adaptationDownStreak++;
    const nextQuality = Math.max(30, streamInfo.config.quality - 8);
    changed = nextQuality !== streamInfo.config.quality;
    streamInfo.config.quality = nextQuality;

    if (bufferPoor && streamInfo.adaptationDownStreak >= 2) {
      const nextStep = Math.min(STREAM_RESOLUTIONS.length - 1, streamInfo.resolutionStep + 1);
      if (nextStep !== streamInfo.resolutionStep) {
        streamInfo.resolutionStep = nextStep;
        streamInfo.config.maxWidth = STREAM_RESOLUTIONS[nextStep].width;
        streamInfo.config.maxHeight = STREAM_RESOLUTIONS[nextStep].height;
        changed = true;
      }
    }

    if (streamInfo.adaptationDownStreak >= 3 && streamInfo.config.everyNthFrame < 4) {
      streamInfo.config.everyNthFrame++;
      changed = true;
    }
  } else {
    streamInfo.adaptationDownStreak = 0;
    streamInfo.adaptationUpStreak++;
    if (streamInfo.adaptationUpStreak < 3) return;

    // 升档上限按会话类型分档：本地最高 60 / 1280，云端最高 40 / 1024
    //（客户端统计看不到「远端浏览器 → 网关」这一段的拥塞，不能让客户端的「良好」把云端会话升回去）
    const maxQuality = streamInfo.remote ? REMOTE_MAX_STREAM_QUALITY : MAX_STREAM_QUALITY;
    const minResolutionStep = streamInfo.remote ? REMOTE_MIN_RESOLUTION_STEP : LOCAL_MIN_RESOLUTION_STEP;
    const nextQuality = Math.min(maxQuality, streamInfo.config.quality + 4);
    changed = nextQuality !== streamInfo.config.quality;
    streamInfo.config.quality = nextQuality;

    if (streamInfo.resolutionStep > minResolutionStep) {
      streamInfo.resolutionStep--;
      streamInfo.config.maxWidth = STREAM_RESOLUTIONS[streamInfo.resolutionStep].width;
      streamInfo.config.maxHeight = STREAM_RESOLUTIONS[streamInfo.resolutionStep].height;
      changed = true;
    }
    if (streamInfo.config.everyNthFrame > 1) {
      if (streamInfo.config.everyNthFrame > streamInfo.baselineEveryNthFrame) {
        streamInfo.config.everyNthFrame--;
        changed = true;
      }
    }
  }

  if (!changed) return;
  streamInfo.lastAdaptAt = now;
  streamInfo.adaptationUpStreak = 0;
  if (streamInfo.useCdpScreencast && streamInfo.cdpSession) {
    void restartCdpScreencast(streamInfo, `stats:${JSON.stringify(stats)}`);
  }
  safeSendWithCallback(
    streamInfo.ws,
    JSON.stringify({
      type: 'streamAdapted',
      config: {
        fps: Math.max(1, Math.round(30 / streamInfo.config.everyNthFrame)),
        quality: streamInfo.config.quality,
        maxWidth: streamInfo.config.maxWidth,
        maxHeight: streamInfo.config.maxHeight,
      },
    }),
    {},
    () => {}
  );
}

function startScreenshotLoop(streamInfo: StreamInfo): void {
  const { ws, sessionId, connectionId, currentFps } = streamInfo;
  const intervalMs = 1000 / currentFps;
  const cid = { connectionId, sessionId };

  logger.info(`Starting screenshot loop fallback at ${currentFps} FPS`, cid);

  if (streamInfo.timerId) {
    clearTimeout(streamInfo.timerId);
    streamInfo.timerId = null;
  }
  if (streamInfo.cdpSession) {
    void stopCdpScreencast(streamInfo);
  }

  const scheduleNextCapture = async () => {
    if (!activeStreams.has(ws)) return;

    const success = await captureAndSend(ws, streamInfo.page, sessionId, connectionId);

    if (!success && streamInfo.page) {
      try {
        const pages = await streamInfo.page.browser().pages();
        const activePage = pages.find((p: Page) => !p.isClosed()) || pages[0];
        if (activePage && activePage !== streamInfo.page) {
          streamInfo.page = activePage;
          logger.info(`Recovered page reference, switching to new page`, cid);
        }
      } catch (recoveryErr: unknown) {
        logger.error(`Failed to recover page: ${recoveryErr}`, cid);
      }
    }

    if (activeStreams.has(ws)) {
      streamInfo.lastFrameTime = Date.now();
      streamInfo.timerId = setTimeout(scheduleNextCapture, intervalMs);
    } else {
      cleanupStreamConnection(ws);
    }
  };

  streamInfo.isActive = true;
  streamInfo.useCdpScreencast = false;
  scheduleNextCapture();
}

async function recoverMissingFrame(streamInfo: StreamInfo): Promise<void> {
  if (streamInfo.recoveringFrame || !streamInfo.isActive || !streamInfo.useCdpScreencast) return;

  streamInfo.recoveringFrame = true;
  const recovered = await captureAndSend(streamInfo.ws, streamInfo.page, streamInfo.sessionId, streamInfo.connectionId);
  streamInfo.recoveringFrame = false;
  streamInfo.lastFrameTime = Date.now();

  if (recovered) {
    streamInfo.recoveryFailures = 0;
    return;
  }

  streamInfo.recoveryFailures++;
  if (streamInfo.recoveryFailures >= 2) {
    logger.warn('CDP frame recovery failed repeatedly, falling back to screenshot loop', {
      connectionId: streamInfo.connectionId,
      sessionId: streamInfo.sessionId,
    });
    streamInfo.useCdpScreencast = false;
    if (streamInfo.starvationTimer) {
      clearInterval(streamInfo.starvationTimer);
      streamInfo.starvationTimer = null;
    }
    startScreenshotLoop(streamInfo);
  }
}

// --- 等待页面就绪 ---
async function waitForPageReady(page: Page, _sessionId: string): Promise<void> {
  if (page.isClosed()) return;
  try {
    const testScreenshot = await Promise.race([
      page.screenshot({ type: 'webp', quality: 30 }),
      new Promise<Buffer>((resolve) => setTimeout(() => resolve(Buffer.alloc(0)), 1000)),
    ]);
    if (testScreenshot.length < 1000) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch {
    /* test screenshot failure is acceptable */
  }
}

// --- 主入口 ---
export async function handleStreamConnection(ws: WebSocket, sessionId: string): Promise<void> {
  const connId = shortId();
  const cid = { connectionId: connId, sessionId };
  logger.info(`Handling '/stream' WebSocket connection`, cid);

  let page: Page | null;
  let initialConfig: SessionConfig | null;

  try {
    page = await browserService.getSessionPage(sessionId);
    initialConfig = browserService.getSessionConfig(sessionId);

    if (!page || !initialConfig) {
      logger.warn(`Session not found or config missing.`, cid);
      ws.close(1011, 'Session invalid or prerequisites missing');
      return;
    }

    const initialFps = initialConfig.fps ?? 30;
    const isRemoteSession = browserService.isRemoteSession(sessionId);
    const streamConfig = buildStreamConfig(initialConfig, isRemoteSession);
    const streamInfo: StreamInfo = {
      ws,
      page,
      sessionId,
      connectionId: connId,
      cdpSession: null,
      isActive: false,
      useCdpScreencast: true,
      timerId: null,
      starvationTimer: null,
      backpressureTimer: null,
      pendingFrameAckId: null,
      droppedFrameCount: 0,
      recoveringFrame: false,
      recoveryFailures: 0,
      lastScreenshotHash: '',
      sentBytes: 0,
      clientStats: null,
      lastAdaptAt: 0,
      adaptationDownStreak: 0,
      adaptationUpStreak: 0,
      // 云端会话的起点就在分辨率阶梯的中间一档（1024x640）
      resolutionStep: isRemoteSession ? REMOTE_MIN_RESOLUTION_STEP : LOCAL_MIN_RESOLUTION_STEP,
      baselineEveryNthFrame: streamConfig.everyNthFrame,
      currentFps: initialFps,
      config: streamConfig,
      frameCount: 0,
      startTime: 0,
      lastFrameTime: Date.now(),
      remote: isRemoteSession,
    };
    activeStreams.set(ws, streamInfo);

    if (streamInfo.config.clip) {
      startScreenshotLoop(streamInfo);
    } else {
      await startCdpScreencast(streamInfo);
    }

    const pageCloseHandler = () => handlePageCloseOrCrash(ws, sessionId, connId, 'browser_closed');
    const pageCrashHandler = () => handlePageCloseOrCrash(ws, sessionId, connId, 'browser_crashed');
    page.once('close', pageCloseHandler);
    page.once('crash', pageCrashHandler);

    const configUpdateListener = async (updatedSessionId: string, updatedConfig: SessionConfig) => {
      if (updatedSessionId !== sessionId) return;

      const currentStreamInfo = activeStreams.get(ws);
      if (!currentStreamInfo) return;

      const newFps = updatedConfig.fps ?? 30;
      const newStreamConfig = buildStreamConfig(updatedConfig, currentStreamInfo.remote);
      const hadClip = Boolean(currentStreamInfo.config.clip);
      const hasClip = Boolean(newStreamConfig.clip);
      currentStreamInfo.config = newStreamConfig;

      if (hadClip !== hasClip) {
        if (hasClip) {
          startScreenshotLoop(currentStreamInfo);
        } else {
          if (currentStreamInfo.timerId) {
            clearTimeout(currentStreamInfo.timerId);
            currentStreamInfo.timerId = null;
          }
          currentStreamInfo.useCdpScreencast = true;
          await startCdpScreencast(currentStreamInfo);
        }
      } else if (currentStreamInfo.currentFps !== newFps) {
        logger.info(`FPS changed: ${currentStreamInfo.currentFps} -> ${newFps}`, cid);
        currentStreamInfo.currentFps = newFps;

        if (currentStreamInfo.useCdpScreencast && currentStreamInfo.cdpSession) {
          restartCdpScreencast(currentStreamInfo, `config-fps:${currentStreamInfo.currentFps}:${newFps}`);
        } else if (!currentStreamInfo.useCdpScreencast) {
          startScreenshotLoop(currentStreamInfo);
        }
      }
    };
    browserService.on('configUpdated', configUpdateListener);

    const tabSwitchedListener = async (switchedSessionId: string, newPage: Page) => {
      if (switchedSessionId !== sessionId) return;
      const currentStreamInfo = activeStreams.get(ws);
      if (!currentStreamInfo || currentStreamInfo.page === newPage) return;

      logger.info(`Tab switched for stream, switching page`, cid);

      currentStreamInfo.page.off('close', pageCloseHandler);
      currentStreamInfo.page.off('crash', pageCrashHandler);

      if (currentStreamInfo.cdpSession) {
        await stopCdpScreencast(currentStreamInfo);
      }

      currentStreamInfo.page = newPage;
      currentStreamInfo.isActive = false;
      currentStreamInfo.useCdpScreencast = true;

      newPage.once('close', pageCloseHandler);
      newPage.once('crash', pageCrashHandler);

      await startCdpScreencast(currentStreamInfo);
    };
    browserService.on('tabSwitched', tabSwitchedListener);

    ws.on('message', (message) => {
      try {
        const parsed = JSON.parse(message.toString()) as { type?: string; stats?: Record<string, unknown> };
        if (parsed.type === 'streamStats' && parsed.stats) handleStreamStats(streamInfo, parsed.stats);
      } catch {
        /* stream control messages are optional; binary frames are ignored */
      }
    });

    ws.on('close', (code, _reason) => {
      logger.info(`'/stream' WebSocket closed. Code: ${code}`, cid);
      page?.off('close', pageCloseHandler);
      page?.off('crash', pageCrashHandler);
      browserService.off('configUpdated', configUpdateListener);
      browserService.off('tabSwitched', tabSwitchedListener);
      cleanupStreamConnection(ws);
    });
    ws.on('error', (error) => {
      logger.error(`'/stream' WebSocket error:`, { ...cid, error: (error as Error).message });
      page?.off('close', pageCloseHandler);
      page?.off('crash', pageCrashHandler);
      browserService.off('configUpdated', configUpdateListener);
      browserService.off('tabSwitched', tabSwitchedListener);
      cleanupStreamConnection(ws);
    });
  } catch (error: unknown) {
    logger.error(`Error handling '/stream':`, { ...cid, error: (error as Error).message });
    ws.close(1011, 'Internal server error during stream setup');
    cleanupStreamConnection(ws);
  }
}

async function handlePageCloseOrCrash(ws: WebSocket, sessionId: string, connId: string, reason: string): Promise<void> {
  logger.warn(`Page closed/crashed. Reason: ${reason}`, { connectionId: connId, sessionId });
  const streamInfo = activeStreams.get(ws);
  if (streamInfo && reason === 'browser_closed') {
    const browser = browserService.getSessionBrowser(sessionId);
    if (browser?.isConnected()) {
      const pages = await browser.pages().catch(() => []);
      const nextPage = pages.find((candidate) => !candidate.isClosed() && !candidate.url().startsWith('devtools://'));
      if (nextPage) {
        streamInfo.page.off('close', handlePageCloseOrCrash.bind(null, ws, sessionId, connId, reason));
        streamInfo.page.off('crash', handlePageCloseOrCrash.bind(null, ws, sessionId, connId, reason));
        if (streamInfo.cdpSession) await stopCdpScreencast(streamInfo);
        streamInfo.page = nextPage;
        streamInfo.isActive = false;
        streamInfo.useCdpScreencast = true;
        nextPage.once('close', () => void handlePageCloseOrCrash(ws, sessionId, connId, 'browser_closed'));
        nextPage.once('crash', () => void handlePageCloseOrCrash(ws, sessionId, connId, 'browser_crashed'));
        await browserService.setActivePage(sessionId, nextPage);
        await startCdpScreencast(streamInfo);
        return;
      }
    }
  }
  sendSessionEndedMessage(ws, reason);
  cleanupStreamConnection(ws);
}

async function cleanupStreamConnection(ws: WebSocket): Promise<void> {
  const streamInfo = activeStreams.get(ws);
  if (streamInfo) {
    const cid = { connectionId: streamInfo.connectionId, sessionId: streamInfo.sessionId };
    streamInfo.isActive = false;

    if (streamInfo.cdpSession) {
      await stopCdpScreencast(streamInfo);
    }

    if (streamInfo.timerId) {
      clearTimeout(streamInfo.timerId);
    }

    if (streamInfo.starvationTimer) {
      clearInterval(streamInfo.starvationTimer);
      streamInfo.starvationTimer = null;
    }

    if (streamInfo.backpressureTimer) {
      clearInterval(streamInfo.backpressureTimer);
      streamInfo.backpressureTimer = null;
    }
    streamInfo.pendingFrameAckId = null;

    activeStreams.delete(ws);
    logger.debug(`Cleaned up '/stream'.`, cid);
  }
  if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
    ws.close(1000, 'Stream cleanup');
  }
}

function sendSessionEndedMessage(ws: WebSocket, reason: string): void {
  if (ws.readyState === WebSocket.OPEN) {
    safeSendWithCallback(ws, JSON.stringify({ type: WS_EVENT_SESSION_ENDED, data: { reason } }), {}, (err) => {
      if (err) logger.error(`Failed to send ${WS_EVENT_SESSION_ENDED}:`, err);
    });
  }
}
