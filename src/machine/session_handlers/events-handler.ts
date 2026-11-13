import { WebSocket, RawData } from 'ws';
import { browserService, SessionConfig } from '../browser.service.js';
import { Page, Frame } from 'puppeteer-core';
import { logger } from '@shared/utils/logger.js';
import { sessionFocusEmitter } from '../utils.js';
import { safeSendWithCallback } from '../../utils/ws-backpressure.js';
import { activeEventConnections } from './events-types.js';
import type { EventConnectionInfo } from './events-types.js';
import { sendNotification, sendConfigSync, sendResponse, sendSessionEndedMessage } from './events-helpers.js';
import {
  handleFileUploadStart,
  handleFileUploadChunk,
  handleFileList,
  handleBrowseDir,
  handleGetThumbnail,
  handleFileInjectInBrowser,
  handleInjectFile,
} from './events-file-ops.js';
import { handleDialogRespond } from './events-dialog.js';
import { handleFileChooserSelect, handleSetFormControl } from './events-form.js';
import { handlePageFind } from './events-page.js';
import { handleRawFocusEvent, mapEventType, mapRawEventType } from './events-focus.js';
import { handleMouseEvents, handleNavigate, handleGoBack, handleGoForward, handleReload } from './events-mouse.js';
import { handleTabAction, handlePaste, handleRemoteClipboard } from './events-tab.js';
import { injectFocusinScript, injectMouseTrackingScript } from './page-inject.js';

export { activeEventConnections } from './events-types.js';

export async function handleEventsConnection(ws: WebSocket, sessionId: string): Promise<void> {
  logger.info(`Handling new '/events' connection for session ${sessionId}`);

  let page: Page | null = null;
  let currentConfig: SessionConfig | null = null;
  let connectionInfo: EventConnectionInfo | null = null;

  try {
    page = await browserService.getSessionPage(sessionId);
    if (!page || page.isClosed()) {
      logger.warn(`Session ${sessionId}: Page unavailable or closed. Closing '/events' socket.`);
      ws.close(1011, 'Session invalid or page unavailable');
      return;
    }

    currentConfig = browserService.getSessionConfig(sessionId);

    if (!currentConfig) {
      logger.error(`Session ${sessionId}: Failed to get initial config. Closing '/events' socket.`);
      ws.close(1011, 'Failed to initialize session config');
      return;
    }

    connectionInfo = {
      page,
      sessionId,
      config: { ...currentConfig },
      listeners: {},
    };
    activeEventConnections.set(ws, connectionInfo);
    browserService.handleConnection(sessionId);

    let lastClipboardContent = '';
    const clipboardPollInterval = setInterval(async () => {
      const conn = activeEventConnections.get(ws);
      if (!conn || conn.page.isClosed() || ws.readyState !== WebSocket.OPEN) {
        clearInterval(clipboardPollInterval);
        return;
      }
      try {
        const result = await conn.page
          .evaluate(() => {
            const fileEvent = window.__fileInputClickEvent;
            if (fileEvent && Date.now() - fileEvent.timestamp < 3000) {
              window.__fileInputClickEvent = null;
              return { filechooser: true, accept: fileEvent.accept, multiple: fileEvent.multiple };
            }
            const clip = window.__clipboardContent || '';
            return { filechooser: false, clipboard: clip };
          })
          .catch(() => ({ filechooser: false, clipboard: '' }));

        if (result.filechooser) {
          const r = result as { filechooser: true; accept: string | null; multiple: boolean };
          sendNotification(ws, 'filechooser', {
            message: 'Remote browser requests file selection',
            accept: r.accept || null,
            multiple: r.multiple || false,
          });
        } else if (result.clipboard && result.clipboard !== lastClipboardContent) {
          lastClipboardContent = result.clipboard;
          sendNotification(ws, 'clipboard', { text: result.clipboard });
        }
      } catch {
        try {
          const freshPage = await browserService.getSessionPage(sessionId);
          if (freshPage) {
            const conn = activeEventConnections.get(ws);
            if (conn) conn.page = freshPage;
          }
        } catch (_recoverErr: unknown) {
          logger.debug('Failed to recover page for clipboard polling:', (_recoverErr as Error)?.message);
        }
      }
    }, 750);
    connectionInfo._clipboardPollInterval = clipboardPollInterval;
    const activityInterval = setInterval(() => browserService.updateActivity(sessionId), 1000);
    connectionInfo._activityInterval = activityInterval;
    logger.info(
      `Stored '/events' connection for session ${sessionId} with initial config: ${JSON.stringify(currentConfig)}`
    );

    sendConfigSync(ws, currentConfig);
    sendTabList(ws, sessionId);

    connectionInfo.listeners.pageCloseHandler = () => handlePageCloseOrCrash(ws, sessionId, 'browser_closed');
    connectionInfo.listeners.pageCrashHandler = () => handlePageCloseOrCrash(ws, sessionId, 'browser_crashed');
    connectionInfo.listeners.frameNavigatedHandler = (frame: Frame) => {
      if (page && !page.isClosed() && frame === page.mainFrame()) {
        const url = frame.url();
        if (!url.startsWith('about:') && !url.startsWith('data:')) {
          logger.info(`Navigation detected for session ${sessionId}: ${url}`);
          sendNotification(ws, 'navigationChanged', { url });
        }
      }
    };
    page.once('close', connectionInfo.listeners.pageCloseHandler);
    page.once('crash', connectionInfo.listeners.pageCrashHandler);
    page.on('framenavigated', connectionInfo.listeners.frameNavigatedHandler);
    logger.info(`Attached page listeners for ${sessionId}`);

    let boundFocusHandler = handleRawFocusEvent.bind(null, page, ws, sessionId) as () => void;
    sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, boundFocusHandler);
    sessionFocusEmitter.on(`rawFocusEvent:${sessionId}`, boundFocusHandler);
    connectionInfo.listeners.rawFocusHandler = boundFocusHandler;
    logger.info(`Subscribed to raw focus events for session ${sessionId}`);

    connectionInfo.listeners.configUpdateListener = async (updatedSessionId: string, newConfig: SessionConfig) => {
      if (updatedSessionId === sessionId) {
        const conn = activeEventConnections.get(ws);
        if (conn) {
          logger.info(`Config updated via service for session ${sessionId}:`, newConfig);
          conn.config = { ...newConfig };
          sendConfigSync(ws, newConfig);
          void injectMouseTrackingScript(
            conn.page,
            newConfig.remoteCursor === true || newConfig.remoteCursorPreview === true
          );
        }
      }
    };
    browserService.on('configUpdated', connectionInfo.listeners.configUpdateListener);
    logger.info(`Attached browserService 'configUpdated' listener for ${sessionId}`);

    connectionInfo.listeners.tabSwitchedListener = async (switchedSessionId: string, newPage: Page) => {
      if (switchedSessionId !== sessionId) return;
      const conn = activeEventConnections.get(ws);
      if (!conn || conn.page === newPage || newPage.isClosed()) return;

      const previousPage = conn.page;
      if (!previousPage.isClosed()) {
        if (conn.listeners.pageCloseHandler) previousPage.off('close', conn.listeners.pageCloseHandler);
        if (conn.listeners.pageCrashHandler) previousPage.off('crash', conn.listeners.pageCrashHandler);
        if (conn.listeners.frameNavigatedHandler)
          previousPage.off('framenavigated', conn.listeners.frameNavigatedHandler);
      }
      if (conn.listeners.rawFocusHandler) {
        sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, conn.listeners.rawFocusHandler);
      }

      page = newPage;
      conn.page = newPage;
      lastClipboardContent = '';
      if (conn.listeners.pageCloseHandler) newPage.once('close', conn.listeners.pageCloseHandler);
      if (conn.listeners.pageCrashHandler) newPage.once('crash', conn.listeners.pageCrashHandler);
      if (conn.listeners.frameNavigatedHandler) newPage.on('framenavigated', conn.listeners.frameNavigatedHandler);

      boundFocusHandler = handleRawFocusEvent.bind(null, newPage, ws, sessionId) as () => void;
      sessionFocusEmitter.on(`rawFocusEvent:${sessionId}`, boundFocusHandler);
      conn.listeners.rawFocusHandler = boundFocusHandler;

      await injectFocusinScript(sessionId, newPage);
      logger.info(`Events connection switched to active tab for session ${sessionId}`);
    };
    browserService.on('tabSwitched', connectionInfo.listeners.tabSwitchedListener);

    connectionInfo.listeners.tabListChangedListener = (changedSessionId: string) => {
      if (changedSessionId === sessionId) sendTabList(ws, sessionId);
    };
    browserService.on('tabListChanged', connectionInfo.listeners.tabListChangedListener);

    connectionInfo.listeners.cursorCalibrationFailedListener = (failedSessionId, failure) => {
      if (failedSessionId === sessionId) {
        sendNotification(ws, 'cursorCalibrationFailed', failure);
      }
    };
    browserService.on('cursorCalibrationFailed', connectionInfo.listeners.cursorCalibrationFailedListener);

    let processingChain: Promise<void> = Promise.resolve();
    ws.on('message', (message: RawData) => {
      browserService.updateSessionActivity(sessionId);
      let payload: unknown;
      try {
        payload = JSON.parse(message.toString());
      } catch {
        payload = null;
      }
      const messageType =
        typeof payload === 'object' && payload !== null ? (payload as { type?: unknown }).type : undefined;
      if (messageType === 'dialogRespond') {
        void handleIncomingEventMessage(ws, message).catch((error: unknown) => {
          logger.error(`Failed to prioritize dialog response for session ${sessionId}:`, error);
        });
        return;
      }
      processingChain = processingChain
        .then(() => handleIncomingEventMessage(ws, message))
        .catch((error: unknown) => {
          logger.error(`Event processing chain failed for session ${sessionId}:`, error);
        });
    });

    ws.on('close', (code, reason) => {
      logger.info(`'/events' WebSocket closed for session ${sessionId}. Code: ${code}, Reason: ${String(reason)}`);
      cleanupEventConnection(ws);
    });

    ws.on('error', (error) => {
      logger.error(`'/events' WebSocket error for session ${sessionId}:`, error);
      cleanupEventConnection(ws);
    });
  } catch (error: unknown) {
    logger.error(`Error setting up '/events' connection for session ${sessionId}:`, error);
    ws.close(1011, 'Internal server error during event setup');
    if (connectionInfo) {
      cleanupEventConnection(ws);
    } else {
      activeEventConnections.delete(ws);
    }
  }
}

async function handleIncomingEventMessage(ws: WebSocket, message: RawData): Promise<void> {
  const connectionInfo = activeEventConnections.get(ws);
  if (!connectionInfo) {
    logger.warn('Received message for a non-tracked WebSocket connection.');
    return;
  }
  const { page, sessionId } = connectionInfo;
  if (page.isClosed()) {
    logger.warn(`Received message for session ${sessionId}, but page is closed.`);
    cleanupEventConnection(ws);
    return;
  }

  let eventType = 'unknown';
  let requestType = 'unknown';
  let requestId: string | number | undefined;

  try {
    const eventData = JSON.parse(message.toString());

    eventType = eventData.type;
    requestType = eventType;
    const data = eventData.data;
    requestId = eventData.requestId;

    if (eventType === 'event' && eventData.event?.type === 'mousemove') {
      logger.debug(`Received mousemove for session ${sessionId}`);
    } else {
      logger.info(`Received event from session ${sessionId}:`, eventType, data);
    }

    switch (eventType) {
      case 'calibrateRemoteCursor': {
        if (data?.action === 'cancel') {
          await browserService.cancelRemoteCursorCalibration(sessionId);
          break;
        }
        const challenge = await browserService.startRemoteCursorCalibration(sessionId, page);
        if (challenge) {
          sendNotification(ws, 'cursorCalibrationChallenge', {
            nonce: challenge.nonce,
            x: challenge.x,
            y: challenge.y,
            index: challenge.index,
            total: challenge.total,
            timeoutMs: 10000,
          });
        }
        break;
      }

      case 'updateClip': {
        const clip = normalizeClip(data);
        const updated = browserService.updateSessionConfig(sessionId, { clip });
        sendResponse(ws, requestType, { success: updated, clip: clip ?? undefined }, requestId);
        break;
      }

      case 'updateConfig': {
        const config = data as Partial<SessionConfig>;
        const updated = browserService.updateSessionConfig(sessionId, config);
        sendResponse(
          ws,
          requestType,
          {
            success: updated,
            config: browserService.getSessionConfig(sessionId),
          },
          requestId
        );
        break;
      }

      case 'fileUploadStart':
        await handleFileUploadStart(ws, sessionId, data, requestType, requestId);
        break;

      case 'fileUploadChunk':
        await handleFileUploadChunk(ws, sessionId, data, requestType, requestId);
        break;

      case 'fileList':
        await handleFileList(ws, sessionId, requestType);
        break;

      case 'browseDir':
        await handleBrowseDir(ws, eventData, requestType);
        break;

      case 'getThumbnail':
        await handleGetThumbnail(ws, eventData, requestType);
        break;

      case 'event': {
        const innerEvent = eventData.event || eventData;
        const innerType = innerEvent.type || '';
        const innerData = innerEvent.data || {};

        if (innerType === 'updateClip') {
          const clip = normalizeClip(innerData.x === undefined ? innerEvent : innerData);
          const updated = browserService.updateSessionConfig(sessionId, { clip });
          sendResponse(ws, requestType, { success: updated, clip: clip ?? undefined }, requestId);
          break;
        }

        if (innerType === 'updateConfig') {
          const config = (innerData as Partial<SessionConfig>) || {};
          const updated = browserService.updateSessionConfig(sessionId, config);
          sendResponse(
            ws,
            requestType,
            {
              success: updated,
              config: browserService.getSessionConfig(sessionId),
            },
            requestId
          );
          break;
        }

        const mappedType = mapEventType(innerType);

        const normalizedData = {
          ...innerData,
          type: mappedType,
        };

        const handled = await handleMouseEvents(
          mappedType,
          normalizedData,
          page,
          ws,
          sessionId,
          requestType,
          requestId
        );
        if (handled && mappedType === 'mouseMove') {
          const calibration = await browserService.verifyRemoteCursorCalibration(sessionId, page);
          if (calibration.status === 'next') {
            sendNotification(ws, 'cursorCalibrationChallenge', {
              nonce: calibration.challenge.nonce,
              x: calibration.challenge.x,
              y: calibration.challenge.y,
              index: calibration.challenge.index,
              total: calibration.challenge.total,
              timeoutMs: Math.max(0, calibration.challenge.expiresAt - Date.now()),
            });
          } else if (calibration.status === 'completed') {
            sendNotification(ws, 'cursorCalibrationCompleted', { success: true });
          }
        }
        break;
      }

      case 'paste':
        // data 缺失时回退传整个 eventData，兼容旧客户端顶层字段 {type:'paste',text:'...'}
        await handlePaste(ws, sessionId, data ?? eventData, requestType, requestId);
        break;

      case 'remoteClipboard':
        await handleRemoteClipboard(ws, sessionId, data, requestType, requestId);
        break;

      case 'fileInjectInBrowser':
        await handleFileInjectInBrowser(ws, sessionId, data, requestType, requestId);
        break;

      case 'dialogRespond':
        await handleDialogRespond(ws, sessionId, data, requestType, requestId);
        break;

      case 'fileChooserSelect':
        await handleFileChooserSelect(ws, sessionId, page, data, requestType, requestId);
        break;

      case 'setFormControl':
        await handleSetFormControl(ws, sessionId, page, data, requestType, requestId);
        break;

      case 'pageFind':
        await handlePageFind(ws, sessionId, page, data, requestType, requestId);
        break;

      case 'injectFile':
        await handleInjectFile(ws, sessionId, eventData, page);
        break;

      case 'tab':
        await handleTabAction(ws, sessionId, page, eventData, requestType, requestId);
        break;

      case 'page.goto':
      case 'navigate':
        await handleNavigate(ws, sessionId, page, data, requestType, requestId);
        break;

      case 'goBack':
        await handleGoBack(ws, page, requestType, requestId);
        break;

      case 'goForward':
        await handleGoForward(ws, page, requestType, requestId);
        break;

      case 'reload':
        await handleReload(ws, page, requestType, requestId);
        break;

      case 'mousemove':
      case 'mousedown':
      case 'mouseup':
      case 'click':
      case 'wheel':
      case 'mousewheel': // 部分客户端（VOT 面板等）发 mousewheel 而非 wheel，缺此别名会掉进 default 被拒
      case 'keydown':
      case 'keyup': {
        const mappedType = mapRawEventType(eventType);
        const rawData = eventData.data ?? eventData;
        await handleMouseEvents(mappedType, rawData, page, ws, sessionId, requestType);
        break;
      }

      default:
        logger.warn(`Unhandled event type received: ${eventType}`);
        sendResponse(ws, requestType, {
          success: false,
          error: `Unhandled event type: ${eventType}`,
        });
    }
  } catch (error: unknown) {
    logger.error(
      `Failed to parse or handle incoming message for session ${sessionId} (event type: ${eventType}):`,
      error
    );
    sendResponse(ws, requestType, {
      success: false,
      error: `Failed to process message: ${(error as Error).message}`,
    });
    if ((error as Error).message.includes('Target closed')) {
      handlePageCloseOrCrash(ws, sessionId, 'browser_closed');
    }
  }
}

function normalizeClip(value: Record<string, unknown> | null | undefined): SessionConfig['clip'] {
  if (!value) return null;
  const x = Number(value.x);
  const y = Number(value.y);
  const width = Number(value.width);
  const height = Number(value.height);
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0) {
    return null;
  }
  return { x, y, width, height };
}

function sendTabList(ws: WebSocket, sessionId: string): void {
  void browserService
    .listBrowserTabs(sessionId)
    .then((tabs) => {
      safeSendWithCallback(ws, JSON.stringify({ type: 'tabList', tabs }), {}, (error) => {
        if (error) logger.error('Failed to send tabList:', error);
      });
    })
    .catch((error: unknown) => {
      logger.error(`Failed to list tabs for session ${sessionId}:`, error);
    });
}

function cleanupEventConnection(ws: WebSocket): void {
  const connectionInfo = activeEventConnections.get(ws);
  const sessionId = connectionInfo?.sessionId;
  if (connectionInfo) {
    const { page, sessionId, listeners } = connectionInfo;
    logger.info(`Cleaning up '/events' connection for session ${sessionId}`);

    if (connectionInfo._clipboardPollInterval) {
      clearInterval(connectionInfo._clipboardPollInterval);
    }
    if (connectionInfo._activityInterval) {
      clearInterval(connectionInfo._activityInterval);
    }
    const functionName = '_emitFocusEvent_' + sessionId.replace(/\W/g, '_');

    if (!page.isClosed()) {
      if (listeners.pageCloseHandler) page.off('close', listeners.pageCloseHandler);
      if (listeners.pageCrashHandler) page.off('crash', listeners.pageCrashHandler);
      if (listeners.frameNavigatedHandler) page.off('framenavigated', listeners.frameNavigatedHandler);
      page
        .evaluate((fnName) => {
          const win = window as unknown as Record<string, unknown>;
          const flagName = `_focusListenerAttached_${fnName}`;
          if (win[flagName]) {
            if (win[fnName]) {
              document.removeEventListener('focusin', win[fnName] as EventListener);
            }
            win[flagName] = false;
          }
        }, functionName)
        .catch((e: unknown) => {
          logger.debug('Error removing focus listener during cleanup:', (e as Error)?.message);
        });
    }

    if (listeners.configUpdateListener) {
      browserService.off('configUpdated', listeners.configUpdateListener);
      logger.info(`Removed browserService 'configUpdated' listener for ${sessionId}`);
    }

    if (listeners.tabSwitchedListener) {
      browserService.off('tabSwitched', listeners.tabSwitchedListener);
      logger.info(`Removed browserService 'tabSwitched' listener for session ${sessionId}`);
    }

    if (listeners.cursorCalibrationFailedListener) {
      browserService.off('cursorCalibrationFailed', listeners.cursorCalibrationFailedListener);
    }

    if (listeners.tabListChangedListener) {
      browserService.off('tabListChanged', listeners.tabListChangedListener);
    }

    if (listeners.rawFocusHandler) {
      sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, listeners.rawFocusHandler);
      logger.info(`Removed rawFocusEvent listener for ${sessionId}`);
    }

    activeEventConnections.delete(ws);
    logger.info(`'/events' connection removed for session ${sessionId}. Remaining: ${activeEventConnections.size}`);
  } else {
    logger.warn('Cleanup called for a non-tracked WebSocket connection.');
  }
  if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
    ws.close(1000, 'Event cleanup complete');
  }
  if (sessionId) browserService.handleDisconnection(sessionId);
}

function handlePageCloseOrCrash(ws: WebSocket, sessionId: string, reason: string): void {
  logger.warn(`Page closed or crashed for session ${sessionId}. Reason: ${reason}. Closing '/events' socket.`);
  sendSessionEndedMessage(ws, reason);
  cleanupEventConnection(ws);
}
