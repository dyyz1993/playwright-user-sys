import { describe, it, expect, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { browserService } from '@machine/browser.service.js';
import { handleStreamConnection } from '@machine/session_handlers/stream.handler.js';
import type { Page } from 'puppeteer-core';

class FakeCdpSession extends EventEmitter {
  public acks: number[] = [];
  public detached = false;

  send(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (method === 'Page.screencastFrameAck') {
      this.acks.push(Number(params?.sessionId));
    }
    if (method === 'Page.stopScreencast') return Promise.resolve();
    if (method === 'Page.screencastFrameAck') return Promise.resolve();
    return Promise.resolve();
  }

  detach(): Promise<void> {
    this.detached = true;
    return Promise.resolve();
  }
}

class FakeWebSocket extends EventEmitter {
  public readyState = WebSocket.OPEN;
  public bufferedAmount = 0;
  public frames: Buffer[] = [];
  public closed = false;

  send(frame: Buffer, _options: { binary: boolean }, callback?: (_error?: Error) => void): void {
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
  page.createCDPSession = async () => cdpSession;
  page.isClosed = () => false;
  page.browser = () => ({
    isConnected: () => true,
    pages: async () => [page as unknown as Page],
  });
  return page;
}

async function setupStream(sessionId: string) {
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
  });
  await handleStreamConnection(websocket as unknown as WebSocket, sessionId);
  return { cdpSession, page, websocket };
}

describe('stream handler frame backpressure', () => {
  afterEach(() => {
    browserService.deleteSession('stream-backpressure-test');
  });

  it('acks a delivered frame only after the WebSocket send callback', async () => {
    const { cdpSession, websocket } = await setupStream('stream-backpressure-test');
    cdpSession.emit('Page.screencastFrame', { data: Buffer.from('frame').toString('base64'), sessionId: 77 });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(websocket.frames).toHaveLength(1);
    expect(cdpSession.acks).toEqual([77]);
    websocket.close();
  });

  it('holds the frame ack until buffered data drains', async () => {
    const { cdpSession, websocket } = await setupStream('stream-backpressure-test');
    websocket.bufferedAmount = 2 * 1024 * 1024;
    cdpSession.emit('Page.screencastFrame', { data: Buffer.from('new-frame').toString('base64'), sessionId: 88 });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(websocket.frames).toHaveLength(0);
    expect(cdpSession.acks).toEqual([]);

    websocket.bufferedAmount = 0;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(cdpSession.acks).toEqual([88]);
    websocket.close();
  });
});
