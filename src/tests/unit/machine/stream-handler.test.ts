import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { browserService } from '@machine/browser.service.js';
import { handleStreamConnection } from '@machine/session_handlers/stream.handler.js';
import type { Page } from 'puppeteer-core';

class FakeCdpSession extends EventEmitter {
  public acks: number[] = [];
  public detached = false;

  send = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'Page.screencastFrameAck') {
      this.acks.push(Number(params?.sessionId));
    }
    return Promise.resolve();
  });

  detach(): Promise<void> {
    this.detached = true;
    return Promise.resolve();
  }
}

class FakeWebSocket extends EventEmitter {
  public readyState = WebSocket.OPEN;
  public bufferedAmount = 0;
  public socket = { setNoDelay: vi.fn() };
  public frames: Array<Buffer | string> = [];
  public closed = false;

  get _socket() {
    return this.socket;
  }

  send(frame: Buffer | string, _options: { binary?: boolean }, callback?: (_error?: Error) => void): void {
    this.frames.push(frame);
    setTimeout(() => callback?.(), 0);
  }

  close(): void {
    this.closed = true;
    this.readyState = WebSocket.CLOSED;
    this.emit('close', 1000, Buffer.from('done'));
  }
}

function createPage(cdpSession: FakeCdpSession) {
  const page = new EventEmitter() as unknown as Page & {
    url: () => string;
    screenshot: (_options: Record<string, unknown>) => Promise<Buffer>;
    createCDPSession: () => Promise<FakeCdpSession>;
    isClosed: () => boolean;
    browser: () => { isConnected: () => boolean; pages: () => Promise<Page[]> };
  };

  page.url = () => 'https://example.com';
  page.screenshot = async () => Buffer.alloc(1200);
  page.viewport = () => ({ width: 1280, height: 800 });
  page.createCDPSession = async () => cdpSession;
  page.isClosed = () => false;
  page.browser = () => ({
    isConnected: () => true,
    pages: async () => [page as unknown as Page],
  });
  return page;
}

async function setupStream(sessionId: string, options?: { remote?: boolean }) {
  const cdpSession = new FakeCdpSession();
  const page = createPage(cdpSession);
  const websocket = new FakeWebSocket();
  browserService.setSession(sessionId, {
    port: 9222,
    browser: page.browser() as never,
    path: '/devtools/browser/test',
    lastActivity: Date.now(),
    startTime: Date.now(),
    wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test',
    config: { fps: 15 },
    sessionId,
    // remote 有值 = 云端会话（经 CDP 连第三方云浏览器），截图 / 推流按云端链路降码率
    ...(options?.remote
      ? {
          remote: {
            provider: 'cloudflare',
            upstreamWs: 'wss://upstream.example',
            connectedAt: Date.now(),
            createRequestedAt: Date.now(),
          },
        }
      : {}),
  });
  await handleStreamConnection(websocket as unknown as WebSocket, sessionId);
  return { cdpSession, page, websocket };
}

function lastScreencastStart(cdpSession: FakeCdpSession): Record<string, unknown> | undefined {
  const starts = (cdpSession.send as unknown as import('vitest').Mock).mock.calls.filter(
    (call: unknown[]) => call[0] === 'Page.startScreencast'
  );
  return starts.at(-1)?.[1] as Record<string, unknown> | undefined;
}

describe('stream handler frame backpressure', () => {
  afterEach(() => {
    browserService.deleteSession('stream-backpressure-test');
  });

  it('acks a delivered frame only after the WebSocket send callback', async () => {
    const { cdpSession, websocket } = await setupStream('stream-backpressure-test');
    cdpSession.emit('Page.screencastFrame', { data: Buffer.from('frame').toString('base64'), sessionId: 77 });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(websocket.frames).toHaveLength(2);
    expect(cdpSession.acks).toEqual([77]);
    websocket.close();
  });

  it('holds the frame ack until buffered data drains', async () => {
    const { cdpSession, websocket } = await setupStream('stream-backpressure-test');
    websocket.bufferedAmount = 2 * 1024 * 1024;
    await new Promise((resolve) => setTimeout(resolve, 70));
    cdpSession.emit('Page.screencastFrame', { data: Buffer.from('new-frame').toString('base64'), sessionId: 88 });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(websocket.frames).toHaveLength(1);
    expect(cdpSession.acks).toEqual([]);

    websocket.bufferedAmount = 0;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(cdpSession.acks).toEqual([88]);
    websocket.close();
  });

  it('throttles duplicate CDP frames to the configured stream rate', async () => {
    const { cdpSession, websocket } = await setupStream('stream-backpressure-test');
    cdpSession.emit('Page.screencastFrame', { data: Buffer.from('first').toString('base64'), sessionId: 1 });
    cdpSession.emit('Page.screencastFrame', { data: Buffer.from('duplicate').toString('base64'), sessionId: 2 });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(websocket.frames).toHaveLength(2);
    expect(cdpSession.acks).toContain(2);
    websocket.close();
  });
});

describe('stream adaptive quality', () => {
  let currentMs = 0;
  let dateNowMock: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    currentMs = Date.now();
    dateNowMock = vi.spyOn(Date, 'now').mockImplementation(() => currentMs);
  });

  afterEach(() => {
    dateNowMock.mockRestore();
    browserService.deleteSession('stream-adaptive-test');
  });

  it('treats a static zero-fps page as neutral and avoids screencast restarts', async () => {
    const { cdpSession, websocket } = await setupStream('stream-adaptive-test');
    (cdpSession.send as unknown as import('vitest').Mock).mockClear();
    const stats = { fps: 0, kbps: 0, renderMs: 120, bufferedBytes: 512 * 1024 };

    for (let report = 0; report < 4; report += 1) {
      websocket.emit('message', Buffer.from(JSON.stringify({ type: 'streamStats', stats })));
      await new Promise((resolve) => setTimeout(resolve, 10));
      currentMs += 4001;
    }

    const starts = cdpSession.send.mock.calls.filter((call: unknown[]) => call[0] === 'Page.startScreencast');
    expect(starts).toHaveLength(0);
    expect(websocket.frames.some((frame) => String(frame).includes('"type":"streamAdapted"'))).toBe(false);
    websocket.close();
  });

  it('degrades quality, resolution and frame interval only from delivery backlog', async () => {
    const { cdpSession, websocket } = await setupStream('stream-adaptive-test');
    const startCalls = cdpSession.send as unknown as import('vitest').Mock;
    startCalls.mockClear();
    const stats = { fps: 2, kbps: 40, renderMs: 120, bufferedBytes: 512 * 1024 };

    const sendStats = async () => {
      websocket.emit('message', Buffer.from(JSON.stringify({ type: 'streamStats', stats })));
      await new Promise((resolve) => setTimeout(resolve, 10));
      currentMs += 4001;
    };

    await sendStats();
    expect(websocket.frames.some((frame) => String(frame).includes('"quality":52'))).toBe(true);

    await sendStats();
    expect(websocket.frames.some((frame) => String(frame).includes('"maxWidth":1024'))).toBe(true);

    await sendStats();
    const starts = cdpSession.send.mock.calls.filter((call) => call[0] === 'Page.startScreencast');
    const latestConfig = starts.at(-1)?.[1] as { quality: number; maxWidth: number; everyNthFrame: number };
    expect(latestConfig).toEqual({
      format: 'webp',
      quality: 36,
      maxWidth: 864,
      maxHeight: 540,
      everyNthFrame: 3,
    });
    websocket.close();
  });

  it('restores quality after three sustained healthy backlog reports', async () => {
    const { cdpSession, websocket } = await setupStream('stream-adaptive-test');
    cdpSession.send.mockClear();
    const poorStats = { fps: 2, kbps: 40, renderMs: 120, bufferedBytes: 512 * 1024 };
    const healthyStats = { fps: 28, kbps: 40, renderMs: 20, bufferedBytes: 32 * 1024 };

    websocket.emit('message', Buffer.from(JSON.stringify({ type: 'streamStats', stats: poorStats })));
    await new Promise((resolve) => setTimeout(resolve, 10));
    currentMs += 4001;

    for (let report = 0; report < 3; report += 1) {
      websocket.emit('message', Buffer.from(JSON.stringify({ type: 'streamStats', stats: healthyStats })));
      await new Promise((resolve) => setTimeout(resolve, 10));
      currentMs += 4001;
    }

    const recoveryStarts = (cdpSession.send as unknown as import('vitest').Mock).mock.calls.filter(
      (call: unknown[]) => call[0] === 'Page.startScreencast'
    );
    const recoveryConfig = recoveryStarts.at(-1)?.[1] as {
      quality: number;
      maxWidth: number;
      maxHeight: number;
      everyNthFrame: number;
    };
    expect(recoveryConfig?.quality).toBe(56);
    expect(recoveryConfig).toMatchObject({ maxWidth: 1280, maxHeight: 800, everyNthFrame: 2 });
    websocket.close();
  });
});

describe('stream start config —— 云端会话起点码率更低（PR-4）', () => {
  afterEach(() => {
    browserService.deleteSession('stream-remote-start-test');
    browserService.deleteSession('stream-local-start-test');
  });

  it('云端会话起点：quality 40、1024x640（fps 15 → everyNthFrame 2，clip 逻辑不变）', async () => {
    const { cdpSession, websocket } = await setupStream('stream-remote-start-test', { remote: true });
    expect(lastScreencastStart(cdpSession)).toEqual({
      format: 'webp',
      quality: 40,
      maxWidth: 1024,
      maxHeight: 640,
      everyNthFrame: 2,
    });
    websocket.close();
  });

  it('本地会话起点不变：quality 60、1280x800', async () => {
    const { cdpSession, websocket } = await setupStream('stream-local-start-test');
    expect(lastScreencastStart(cdpSession)).toEqual({
      format: 'webp',
      quality: 60,
      maxWidth: 1280,
      maxHeight: 800,
      everyNthFrame: 2,
    });
    websocket.close();
  });
});

describe('stream adaptive quality —— 云端会话回升封顶（PR-4）', () => {
  let currentMs = 0;
  let dateNowMock: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    currentMs = Date.now();
    dateNowMock = vi.spyOn(Date, 'now').mockImplementation(() => currentMs);
  });

  afterEach(() => {
    dateNowMock.mockRestore();
    browserService.deleteSession('stream-remote-adaptive-test');
  });

  it('云端会话「良好」连报也不会升过 40 / 回到 1280：起点就是上限时什么都不动', async () => {
    const { cdpSession, websocket } = await setupStream('stream-remote-adaptive-test', { remote: true });
    (cdpSession.send as unknown as import('vitest').Mock).mockClear();
    const healthyStats = { fps: 28, kbps: 40, renderMs: 20, bufferedBytes: 32 * 1024 };

    for (let report = 0; report < 5; report += 1) {
      websocket.emit('message', Buffer.from(JSON.stringify({ type: 'streamStats', stats: healthyStats })));
      await new Promise((resolve) => setTimeout(resolve, 10));
      currentMs += 4001;
    }

    // 质量已在云端上限（40）、分辨率已在云端下限（step 1 = 1024）：没有升档重启，也没有 streamAdapted
    const starts = (cdpSession.send as unknown as import('vitest').Mock).mock.calls.filter(
      (call: unknown[]) => call[0] === 'Page.startScreencast'
    );
    expect(starts).toHaveLength(0);
    expect(websocket.frames.some((frame) => String(frame).includes('"type":"streamAdapted"'))).toBe(false);
    websocket.close();
  });

  it('云端会话降档后回升：质量回到 40 封顶、分辨率回到 1024（不回 1280）', async () => {
    const { cdpSession, websocket } = await setupStream('stream-remote-adaptive-test', { remote: true });
    (cdpSession.send as unknown as import('vitest').Mock).mockClear();
    const poorStats = { fps: 2, kbps: 40, renderMs: 120, bufferedBytes: 512 * 1024 };
    const healthyStats = { fps: 28, kbps: 40, renderMs: 20, bufferedBytes: 32 * 1024 };

    const sendStats = async (stats: Record<string, number>) => {
      websocket.emit('message', Buffer.from(JSON.stringify({ type: 'streamStats', stats })));
      await new Promise((resolve) => setTimeout(resolve, 10));
      currentMs += 4001;
    };

    // 一轮「差」：质量 40 → 32（连报一轮还不够降分辨率，step 仍是 1 = 1024）
    await sendStats(poorStats);
    // 连报「好」：质量最多升回 40，分辨率最多回到 step 1（1024）
    for (let report = 0; report < 6; report += 1) {
      await sendStats(healthyStats);
    }

    const recoveryConfig = lastScreencastStart(cdpSession) as {
      quality: number;
      maxWidth: number;
      maxHeight: number;
    };
    expect(recoveryConfig.quality).toBe(40);
    expect(recoveryConfig.maxWidth).toBe(1024);
    expect(recoveryConfig.maxHeight).toBe(640);

    // 全程任何一次升档都不能越过云端上限
    const allStarts = (cdpSession.send as unknown as import('vitest').Mock).mock.calls.filter(
      (call: unknown[]) => call[0] === 'Page.startScreencast'
    );
    for (const [, config] of allStarts) {
      const params = config as { quality: number; maxWidth: number };
      expect(params.quality).toBeLessThanOrEqual(40);
      expect(params.maxWidth).toBeLessThanOrEqual(1024);
    }
    websocket.close();
  });
});
