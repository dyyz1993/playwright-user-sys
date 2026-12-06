import { test, expect, type Browser, type Page, type TestInfo } from 'playwright/test';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';

type SentMessage = {
  type?: string;
  action?: string;
  x?: number;
  y?: number;
  clickCount?: number;
  key?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  tabId?: string;
  data?: { url?: string; text?: string };
  stats?: { fps?: number; kbps?: number; renderMs?: number; bufferedBytes?: number };
  [key: string]: unknown;
};

type FakeSocket = {
  url: string;
  readyState: number;
  sent: string[];
  onmessage: ((event: { data: unknown }) => void) | null;
  close: (code?: number, reason?: string) => void;
};

type DiyBrowserState = {
  sockets: FakeSocket[];
  createdObjectUrls: string[];
  revokedObjectUrls: string[];
};

async function installFakeWebSockets(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const browserWindow = window as typeof window & {
      __diySockets?: unknown[];
      __diyCreatedObjectUrls?: string[];
      __diyRevokedObjectUrls?: string[];
    };
    const sockets: unknown[] = [];
    const createdObjectUrls: string[] = [];
    const revokedObjectUrls: string[] = [];
    browserWindow.__diySockets = sockets;
    browserWindow.__diyCreatedObjectUrls = createdObjectUrls;
    browserWindow.__diyRevokedObjectUrls = revokedObjectUrls;

    const originalCreateObjectUrl = URL.createObjectURL.bind(URL);
    const originalRevokeObjectUrl = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = ((input: Blob) => {
      const url = originalCreateObjectUrl(input);
      createdObjectUrls.push(url);
      return url;
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = ((url: string) => {
      revokedObjectUrls.push(url);
      originalRevokeObjectUrl(url);
    }) as typeof URL.revokeObjectURL;

    class FakeWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;

      url: string;
      binaryType = 'blob';
      readyState = FakeWebSocket.OPEN;
      bufferedAmount = 0;
      sent: string[] = [];
      onopen: ((event?: unknown) => void) | null = null;
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror: ((event?: unknown) => void) | null = null;
      onclose: ((event: { code: number; reason: string }) => void) | null = null;

      constructor(url: string) {
        this.url = String(url);
        sockets.push(this);
        setTimeout(() => this.onopen?.({ type: 'open' }), 0);
      }

      send(data: string | ArrayBuffer): void {
        if (typeof data !== 'string') return;
        this.sent.push(data);
      }

      close(code = 1000, reason = ''): void {
        if (this.readyState === FakeWebSocket.CLOSED) return;
        this.readyState = FakeWebSocket.CLOSING;
        setTimeout(() => {
          this.readyState = FakeWebSocket.CLOSED;
          this.onclose?.({ code, reason });
        }, 0);
      }

      addEventListener(type: string, listener: (event?: unknown) => void): void {
        const key = ('on' + type) as keyof this;
        this[key] = listener as never;
      }

      removeEventListener(type: string): void {
        const key = ('on' + type) as keyof this;
        this[key] = null as never;
      }
    }

    window.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  });
}

async function browserState(page: Page): Promise<DiyBrowserState> {
  return page.evaluate(() => {
    const browserWindow = window as typeof window & {
      __diySockets?: unknown[];
      __diyCreatedObjectUrls?: string[];
      __diyRevokedObjectUrls?: string[];
    };
    return {
      sockets: browserWindow.__diySockets as DiyBrowserState['sockets'],
      createdObjectUrls: browserWindow.__diyCreatedObjectUrls ?? [],
      revokedObjectUrls: browserWindow.__diyRevokedObjectUrls ?? [],
    };
  });
}

function parseSent(socket: FakeSocket | undefined): SentMessage[] {
  return (socket?.sent ?? []).map((message) => JSON.parse(message) as SentMessage);
}

function socketFor(state: DiyBrowserState, path: string): FakeSocket | undefined {
  return state.sockets.find((socket) => socket.url.includes(path));
}

async function sentMessages(page: Page, path: string): Promise<SentMessage[]> {
  const state = await browserState(page);
  return parseSent(socketFor(state, path));
}

let server: http.Server;
let baseUrl: string;

async function connectViewer(page: Page): Promise<void> {
  await page.goto(
    `${baseUrl}/examples/diy-viewer/index.html?sessionId=e2e%20session&token=viewer%20token&wsHost=e2e.example%3A3000&autoConnect=1`
  );
  await expect(page.locator('#sessionId')).toHaveValue('e2e session');
  await expect(page.locator('#token')).toHaveValue('viewer token');
  await expect(page.locator('#wsHost')).toHaveValue('e2e.example:3000');
  await expect(page.locator('#streamStatus')).toHaveText('已连接');
  await expect(page.locator('#eventsStatus')).toHaveText('已连接');

  const state = await browserState(page);
  const stream = socketFor(state, '/stream');
  const events = socketFor(state, '/events');
  expect(stream?.url).toBe('ws://e2e.example:3000/ws/e2e%20session/stream?token=viewer%20token');
  expect(events?.url).toBe('ws://e2e.example:3000/ws/e2e%20session/events?token=viewer%20token');
}

async function makeRemoteFrame(page: Page): Promise<number[]> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 800;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable');
    const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
    gradient.addColorStop(0, '#1d4ed8');
    gradient.addColorStop(1, '#f97316');
    context.fillStyle = gradient;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#ffffff';
    context.font = 'bold 48px system-ui';
    context.fillText('DIY VIEWER', 520, 410);
    return canvas.toDataURL('image/png');
  });
  return Array.from(Buffer.from(dataUrl.split(',')[1], 'base64'));
}

async function sendFrame(page: Page, frame: number[]): Promise<void> {
  await page.evaluate(
    ({ path, bytes }) => {
      const state = window as unknown as {
        __diySockets?: Array<{
          url: string;
          onmessage: ((event: { data: unknown }) => void) | null;
        }>;
      };
      state.__diySockets
        ?.find((socket) => socket.url.includes(path))
        ?.onmessage?.({ data: Uint8Array.from(bytes).buffer });
    },
    { path: '/stream', bytes: frame }
  );
}

async function sendEventsMessage(page: Page, message: string): Promise<void> {
  await page.evaluate(
    ({ path, message }) => {
      const state = window as unknown as {
        __diySockets?: Array<{
          url: string;
          onmessage: ((event: { data: unknown }) => void) | null;
        }>;
      };
      state.__diySockets?.find((socket) => socket.url.includes(path))?.onmessage?.({ data: message });
    },
    { path: '/events', message }
  );
}

async function closeSocket(page: Page, path: string, code: number, reason: string): Promise<void> {
  await page.evaluate(
    ({ path, code, reason }) => {
      const state = window as unknown as {
        __diySockets?: Array<{
          url: string;
          close?: (code?: number, reason?: string) => void;
        }>;
      };
      state.__diySockets?.find((socket) => socket.url.includes(path))?.close?.(code, reason);
    },
    { path, code, reason }
  );
}

async function loadFrame(page: Page): Promise<void> {
  const frame = await makeRemoteFrame(page);
  await sendFrame(page, frame);
}

async function prepareMappedScreen(page: Page): Promise<{ centerX: number; centerY: number }> {
  await page.locator('#viewport').evaluate((element) => {
    element.style.position = 'fixed';
    element.style.top = '0px';
    element.style.left = '0px';
    element.style.zIndex = '10';
    element.style.width = '1000px';
    element.style.height = '1000px';
  });
  await expect.poll(async () => page.locator('#screen').boundingBox()).toMatchObject({ width: 1000, height: 1000 });
  const box = await page.locator('#screen').boundingBox();
  if (!box) throw new Error('Remote screen is not visible');
  return {
    centerX: box.x + box.width / 2,
    centerY: box.y + box.height / 2,
  };
}

async function attachScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name + '.png');
  await page.screenshot({ path, fullPage: false });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

async function openViewerPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1800, height: 1400 },
    deviceScaleFactor: 1,
    isMobile: false,
  });
  const page = await context.newPage();
  return page;
}

test.describe('DIY remote viewer example', () => {
  test.beforeAll(async () => {
    const contentTypes: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
    };
    server = http.createServer(async (request, response) => {
      try {
        const requestUrl = new URL(request.url ?? '/', `http://${request.headers.host}`);
        const filePath = resolve(process.cwd(), '.' + decodeURIComponent(requestUrl.pathname));
        if (!filePath.startsWith(process.cwd())) {
          response.writeHead(403).end();
          return;
        }
        const body = await readFile(filePath);
        response.writeHead(200, { 'content-type': contentTypes[extname(filePath)] ?? 'application/octet-stream' });
        response.end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', resolveListen);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Static server did not expose a port');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  test('auto-connects from URL parameters to both protocol channels', async ({ browser }) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);

    const state = await browserState(page);
    expect(state.sockets).toHaveLength(2);
    await expect(page.locator('#eventLog')).toContainText('画面通道已打开');
    await expect(page.locator('#eventLog')).toContainText('控制通道已打开');
    await page.close();
  });

  test('renders binary frames and releases the previous object URL', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);

    await loadFrame(page);
    await expect(page.locator('#screen')).toHaveJSProperty('naturalWidth', 1280);
    await expect(page.locator('#screen')).toHaveJSProperty('naturalHeight', 800);
    await expect(page.locator('#frameSize')).toHaveText('1280 × 800');
    await prepareMappedScreen(page);
    await attachScreenshot(page, testInfo, 'diy-viewer-connected');

    const firstState = await browserState(page);
    const firstUrl = firstState.createdObjectUrls.at(-1);
    expect(firstUrl).toBeTruthy();

    await loadFrame(page);
    const state = await browserState(page);
    const latestUrl = state.createdObjectUrls.at(-1);
    expect(latestUrl).toBeTruthy();
    expect(latestUrl).not.toBe(firstUrl);
    expect(state.revokedObjectUrls).toContain(firstUrl);
    await expect(page.locator('#screen')).toHaveJSProperty('naturalWidth', 1280);
    await page.close();
  });

  test('sends numeric stream statistics after opening the frame channel', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);
    await loadFrame(page);

    await expect.poll(async () => (await sentMessages(page, '/stream')).length, { timeout: 5_000 }).toBeGreaterThan(0);
    const messages = await sentMessages(page, '/stream');
    const stats = messages.at(-1)?.stats;
    expect(messages.at(-1)).toMatchObject({ type: 'streamStats' });
    expect(Number.isFinite(stats?.fps)).toBe(true);
    expect(Number.isFinite(stats?.kbps)).toBe(true);
    expect(Number.isFinite(stats?.renderMs)).toBe(true);
    expect(Number.isFinite(stats?.bufferedBytes)).toBe(true);
    await page.close();
  });

  test('maps a centered real click to remote mousedown, mouseup and click', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);
    await loadFrame(page);
    await expect(page.locator('#frameSize')).toHaveText('1280 × 800');
    const point = await prepareMappedScreen(page);

    await page.mouse.click(point.centerX, point.centerY);
    const messages = await sentMessages(page, '/events');
    const clickMessages = messages.slice(-3);
    expect(clickMessages.map((message) => message.type)).toEqual(['mousedown', 'mouseup', 'click']);
    for (const message of clickMessages) {
      expect(message).toMatchObject({ x: 640, y: 400, clickCount: 1 });
    }
    await attachScreenshot(page, testInfo, 'diy-viewer-after-control');
    await page.close();
  });

  test('ignores blank-space clicks and maps an edge click without negative values', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);
    await loadFrame(page);
    const point = await prepareMappedScreen(page);
    const box = await page.locator('#screen').boundingBox();
    if (!box) throw new Error('Remote screen is not visible');

    const before = (await sentMessages(page, '/events')).length;
    await page.mouse.click(point.centerX, box.y + 3);
    await page.waitForTimeout(50);
    expect((await sentMessages(page, '/events')).length).toBe(before);

    await page.mouse.click(box.x + 1, box.y + 190);
    const messages = await sentMessages(page, '/events');
    const clickMessages = messages.slice(before);
    expect(clickMessages.map((message) => message.type)).toEqual(['mousemove', 'mousedown', 'mouseup', 'click']);
    expect(clickMessages.at(-1)).toMatchObject({ x: 1, y: 3 });
    for (const message of clickMessages) {
      expect(message.x).toBeGreaterThanOrEqual(0);
      expect(message.y).toBeGreaterThanOrEqual(0);
    }
    await page.close();
  });

  test('forwards real wheel input and prevents local scrolling', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);
    await loadFrame(page);
    const point = await prepareMappedScreen(page);

    await page.mouse.move(point.centerX, point.centerY);
    await page.mouse.wheel(12, 120);
    const messages = await sentMessages(page, '/events');
    expect(messages.at(-1)).toMatchObject({
      type: 'wheel',
      deltaX: 12,
      deltaY: 120,
    });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.close();
  });

  test('forwards normal and explicit modifier key events', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);
    await loadFrame(page);
    const point = await prepareMappedScreen(page);
    await page.mouse.click(point.centerX, point.centerY);
    await page.keyboard.press('a');

    const messages = await sentMessages(page, '/events');
    expect(messages.at(-2)).toMatchObject({
      type: 'keydown',
      key: 'a',
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
    expect(messages.at(-1)).toMatchObject({ type: 'keyup', key: 'a' });

    await page.locator('#ctrlKey').check();
    await page.locator('#keyInput').fill('A');
    await page.locator('#keyDownButton').click();
    await page.locator('#keyUpButton').click();
    await page.locator('#ctrlKey').uncheck();
    await page.locator('#shiftKey').check();
    await page.locator('#keyInput').fill('B');
    await page.locator('#keyDownButton').click();

    const explicitMessages = await sentMessages(page, '/events');
    expect(explicitMessages.at(-3)).toMatchObject({
      type: 'keydown',
      key: 'A',
      ctrlKey: true,
      shiftKey: false,
    });
    expect(explicitMessages.at(-2)).toMatchObject({
      type: 'keyup',
      key: 'A',
      ctrlKey: true,
    });
    expect(explicitMessages.at(-1)).toMatchObject({
      type: 'keydown',
      key: 'B',
      ctrlKey: false,
      shiftKey: true,
    });
    await page.close();
  });

  test('sends navigation protocol messages', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);

    await page.locator('#urlInput').fill('example.com/path');
    await page.locator('#navigateButton').click();
    await page.locator('#backButton').click();
    await page.locator('#forwardButton').click();
    await page.locator('#reloadButton').click();

    const messages = await sentMessages(page, '/events');
    expect(messages.at(-4)).toMatchObject({
      type: 'navigate',
      data: { url: 'https://example.com/path' },
    });
    expect(messages.at(-3)).toMatchObject({ type: 'goBack' });
    expect(messages.at(-2)).toMatchObject({ type: 'goForward' });
    expect(messages.at(-1)).toMatchObject({ type: 'reload' });
    await page.close();
  });

  test('renders tab lists and sends tab lifecycle messages', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);

    await sendEventsMessage(
      page,
      JSON.stringify({
        type: 'tabList',
        tabs: [
          { id: 'tab-1', title: 'OpenAI', url: 'https://openai.com', active: true },
          { id: 'tab-2', title: 'Example', url: 'https://example.com', active: false },
        ],
      })
    );

    const tabBar = page.locator('#tabBar');
    await expect(tabBar.locator('.tab-title', { hasText: 'OpenAI' })).toBeVisible();
    await expect(tabBar.locator('.tab-title', { hasText: 'Example' })).toBeVisible();
    await expect(tabBar.locator('.tab.active')).toContainText('OpenAI');

    await tabBar.locator('.tab-title', { hasText: 'Example' }).click();
    await page.getByRole('button', { name: '新建标签页' }).click();
    await page.getByLabel('关闭标签页 OpenAI').click();

    const messages = await sentMessages(page, '/events');
    expect(messages.at(-3)).toMatchObject({
      type: 'tab',
      action: 'switch',
      tabId: 'tab-2',
    });
    expect(messages.at(-2)).toMatchObject({ type: 'tab', action: 'create' });
    expect(messages.at(-1)).toMatchObject({
      type: 'tab',
      action: 'close',
      tabId: 'tab-1',
    });
    await page.close();
  });

  test('fills remote clipboard UI and sends paste data', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);

    await sendEventsMessage(page, JSON.stringify({ type: 'clipboard', event: { text: 'DIY 剪贴板 ✅' } }));
    await expect(page.locator('#remoteClipboard')).toHaveValue('DIY 剪贴板 ✅');

    await page.locator('#pasteInput').fill('粘贴中文和emoji');
    await page.locator('#pasteButton').click();
    expect((await sentMessages(page, '/events')).at(-1)).toEqual({
      type: 'paste',
      data: { text: '粘贴中文和emoji' },
    });
    await page.close();
  });

  test('stops stream statistics after the stream channel closes', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);
    await expect.poll(async () => (await sentMessages(page, '/stream')).length, { timeout: 5_000 }).toBeGreaterThan(0);

    await closeSocket(page, '/stream', 1006, 'transport lost');
    await expect(page.locator('#eventsStatus')).toHaveText('已关闭 1000');
    await expect(page.locator('#streamStatus')).toHaveText('画面通道关闭');
    await expect(page.locator('#disconnectButton')).toBeDisabled();

    let state = await browserState(page);
    const statsAfterClose = socketFor(state, '/stream')?.sent.length ?? 0;
    await page.waitForTimeout(2_100);
    state = await browserState(page);
    expect(socketFor(state, '/stream')?.sent.length).toBe(statsAfterClose);
    await page.close();
  });

  test('stops stream statistics after a session-ended event', async ({ browser }, testInfo) => {
    const page = await openViewerPage(browser);
    await installFakeWebSockets(page);
    await connectViewer(page);
    await expect.poll(async () => (await sentMessages(page, '/stream')).length, { timeout: 5_000 }).toBeGreaterThan(0);

    await sendEventsMessage(page, JSON.stringify({ type: 'sessionEnded', data: { reason: 'released' } }));
    const state = await browserState(page);
    await expect(page.locator('#eventsStatus')).toHaveText('已关闭 1000');
    await expect(page.locator('#streamStatus')).toHaveText('已关闭 1000');

    const statsAfterClose = socketFor(state, '/stream')?.sent.length ?? 0;
    await page.waitForTimeout(2_100);
    const nextState = await browserState(page);
    expect(socketFor(nextState, '/stream')?.sent.length).toBe(statsAfterClose);
    await page.close();
  });
});
