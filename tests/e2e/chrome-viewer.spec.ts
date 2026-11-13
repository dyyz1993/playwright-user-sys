import { test, expect, type Browser, type Page, type TestInfo } from 'playwright/test';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';

type SentMessage = {
  type?: string;
  action?: string;
  x?: number;
  y?: number;
  key?: string;
  tabId?: string;
  ctrlKey?: boolean;
  code?: string;
  data?: { url?: string; text?: string; value?: string };
  event?: { type?: string; data?: { value?: string; key?: string; ctrlKey?: boolean } };
  stats?: { fps?: number; kbps?: number; renderMs?: number; bufferedBytes?: number };
  requestId?: string;
  [key: string]: unknown;
};

type FakeSocket = {
  url: string;
  readyState: number;
  sent: string[];
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  close: (code?: number, reason?: string) => void;
};

type ChromeBrowserState = {
  sockets: FakeSocket[];
  createdObjectUrls: string[];
  revokedObjectUrls: string[];
  clipboardText: string;
};

async function installTestEnvironment(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const browserWindow = window as typeof window & {
      __chromeSockets?: unknown[];
      __chromeCreatedObjectUrls?: string[];
      __chromeRevokedObjectUrls?: string[];
      __chromeClipboardText?: string;
    };
    const sockets: unknown[] = [];
    const createdObjectUrls: string[] = [];
    const revokedObjectUrls: string[] = [];
    browserWindow.__chromeSockets = sockets;
    browserWindow.__chromeCreatedObjectUrls = createdObjectUrls;
    browserWindow.__chromeRevokedObjectUrls = revokedObjectUrls;
    browserWindow.__chromeClipboardText = '';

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

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: async () => browserWindow.__chromeClipboardText || 'LOCAL CLIPBOARD',
        writeText: async (text: string) => {
          browserWindow.__chromeClipboardText = text;
        },
      },
    });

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
        if (typeof data === 'string') this.sent.push(data);
      }

      close(code = 1000, reason = ''): void {
        if (this.readyState === FakeWebSocket.CLOSED) return;
        this.readyState = FakeWebSocket.CLOSING;
        setTimeout(() => {
          this.readyState = FakeWebSocket.CLOSED;
          this.onclose?.({ code, reason });
        }, 0);
      }
    }

    window.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  });
}

async function browserState(page: Page): Promise<ChromeBrowserState> {
  return page.evaluate(() => {
    const browserWindow = window as unknown as {
      __chromeSockets?: ChromeBrowserState['sockets'];
      __chromeCreatedObjectUrls?: string[];
      __chromeRevokedObjectUrls?: string[];
      __chromeClipboardText?: string;
    };
    return {
      sockets: browserWindow.__chromeSockets ?? [],
      createdObjectUrls: browserWindow.__chromeCreatedObjectUrls ?? [],
      revokedObjectUrls: browserWindow.__chromeRevokedObjectUrls ?? [],
      clipboardText: browserWindow.__chromeClipboardText ?? '',
    };
  });
}

function parseSent(socket: FakeSocket | undefined): SentMessage[] {
  return (socket?.sent ?? []).map((message) => JSON.parse(message) as SentMessage);
}

function socketFor(state: ChromeBrowserState, path: string): FakeSocket | undefined {
  return state.sockets.find((socket) => socket.url.includes(path));
}

async function sentMessages(page: Page, path: string): Promise<SentMessage[]> {
  const state = await browserState(page);
  return parseSent(socketFor(state, path));
}

async function sendEventsMessage(page: Page, message: string): Promise<void> {
  await page.evaluate(
    ({ message }) => {
      const state = window as unknown as {
        __chromeSockets?: Array<{ url: string; onmessage: ((event: { data: unknown }) => void) | null }>;
      };
      state.__chromeSockets?.find((socket) => socket.url.includes('/events'))?.onmessage?.({ data: message });
    },
    { message }
  );
}

async function sendResponse(page: Page, requestType: string, data: Record<string, unknown>): Promise<void> {
  const messages = await sentMessages(page, '/events');
  const candidates = messages.filter((message) => message.type === requestType && message.requestId);
  const request = candidates[candidates.length - 1];
  if (!request?.requestId) throw new Error('No matching request found');
  await sendEventsMessage(page, JSON.stringify({ type: 'response', requestType, requestId: request.requestId, data }));
}

async function makeFrame(page: Page): Promise<number[]> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 800;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable');
    const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
    gradient.addColorStop(0, '#1967d2');
    gradient.addColorStop(1, '#f9ab00');
    context.fillStyle = gradient;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#ffffff';
    context.font = 'bold 54px system-ui';
    context.fillText('CHROME VIEWER', 490, 410);
    return canvas.toDataURL('image/png');
  });
  return Array.from(Buffer.from(dataUrl.split(',')[1], 'base64'));
}

async function sendFrame(page: Page): Promise<void> {
  const bytes = await makeFrame(page);
  await page.evaluate(
    ({ bytes }) => {
      const state = window as unknown as {
        __chromeSockets?: Array<{ url: string; onmessage: ((event: { data: unknown }) => void) | null }>;
      };
      state.__chromeSockets
        ?.find((socket) => socket.url.includes('/stream'))
        ?.onmessage?.({ data: Uint8Array.from(bytes).buffer });
    },
    { bytes }
  );
}

async function connectViewer(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1800, height: 1400 } });
  const page = await context.newPage();
  await installTestEnvironment(page);
  await page.goto(
    `http://${chromeBaseUrl}/chrome-viewer/index.html?sessionId=chrome%20session&token=chrome%20token&wsHost=chrome.example%3A3000&autoConnect=1`
  );
  await expect(page.locator('#sessionId')).toHaveValue('chrome session');
  await expect(page.locator('#token')).toHaveValue('chrome token');
  await expect(page.locator('#streamStatus')).toHaveText('Stream: 已连接');
  await expect(page.locator('#eventsStatus')).toHaveText('Events: 已连接');
  const state = await browserState(page);
  const stream = socketFor(state, '/stream');
  const events = socketFor(state, '/events');
  expect(stream?.url).toBe('ws://chrome.example:3000/ws/chrome%20session/stream?token=chrome%20token');
  expect(events?.url).toBe('ws://chrome.example:3000/ws/chrome%20session/events?token=chrome%20token');
  expect(page.locator('#goButton')).toBeEnabled();
  return page;
}

async function attachScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

let server: http.Server;
let chromeBaseUrl: string;

test.describe('Chrome style remote viewer', () => {
  test.beforeAll(async () => {
    const contentTypes: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
    };
    server = http.createServer(async (request, response) => {
      try {
        const requestUrl = new URL(request.url ?? '/', `http://${request.headers.host}`);
        const viewerRoot = resolve(process.cwd(), 'public/chrome-viewer');
        const relativePath = decodeURIComponent(requestUrl.pathname).replace(/^\/chrome-viewer/, '');
        const filePath = resolve(viewerRoot, '.' + relativePath);
        if (!filePath.startsWith(viewerRoot)) {
          response.writeHead(403).end();
          return;
        }
        const body = await readFile(filePath);
        response.writeHead(200, {
          'content-type': contentTypes[extname(filePath)] ?? 'application/octet-stream',
        });
        response.end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Static server did not expose a port');
    chromeBaseUrl = `127.0.0.1:${address.port}`;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  test('renders a Chrome shell and connects both protocol channels', async ({ browser }) => {
    const page = await connectViewer(browser);
    await expect(page.locator('.chrome-window')).toBeVisible();
    await expect(page.locator('.omnibox')).toHaveCSS('border-radius', /(34px|17px|999px)/);
    await expect(page.locator('#emptyState')).toContainText('等待画面');
    const messages = await sentMessages(page, '/events');
    expect(messages.filter((message) => message.type === 'tab')).toHaveLength(0);
    await page.screenshot({ path: 'test-results/chrome-viewer-shell.png', fullPage: true });
  });

  test('renders tabs and reports server errors when closing the only tab', async ({ browser }) => {
    const page = await connectViewer(browser);
    await sendEventsMessage(
      page,
      JSON.stringify({
        type: 'tabList',
        tabs: [
          { id: 'tab-one', title: 'OpenAI', url: 'https://openai.com', active: true },
          { id: 'tab-two', title: 'Playwright', url: 'https://playwright.dev', active: false },
        ],
      })
    );
    await expect(page.locator('.chrome-tab')).toHaveCount(2);
    await expect(page.locator('.chrome-tab.active')).toContainText('OpenAI');
    await expect(page.locator('#omnibox')).toHaveValue('https://openai.com');
    await page.locator('.new-tab').click();
    await page.locator('.chrome-tab').nth(1).click();
    await page.locator('.tab-close').nth(1).click();
    let messages = await sentMessages(page, '/events');
    expect(messages.slice(-3)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'tab', action: 'create', requestId: expect.any(String) }),
        expect.objectContaining({ type: 'tab', action: 'switch', tabId: 'tab-two', requestId: expect.any(String) }),
        expect.objectContaining({ type: 'tab', action: 'close', tabId: 'tab-two', requestId: expect.any(String) }),
      ])
    );
    await sendResponse(page, 'tab', { success: false, error: 'Cannot close the only tab' });
    await expect(page.locator('#alertStatus')).toContainText('Cannot close the only tab');
    messages = await sentMessages(page, '/events');
    expect(messages.filter((message) => message.type === 'tab')).toHaveLength(3);
  });

  test('renders PNG frames and maps clicks through object-fit letterboxing', async ({ browser }) => {
    const page = await connectViewer(browser);
    await sendFrame(page);
    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#frameStatus')).toContainText('1280×800');
    const state = await browserState(page);
    expect(state.createdObjectUrls.length).toBeGreaterThan(0);

    await page.locator('#viewport').evaluate((element) => {
      element.style.position = 'fixed';
      element.style.inset = '0';
      element.style.zIndex = '20';
      element.style.width = '1000px';
      element.style.height = '1000px';
    });
    await expect.poll(async () => page.locator('#screen').boundingBox()).toMatchObject({ width: 1000, height: 1000 });
    const box = await page.locator('#screen').boundingBox();
    if (!box) throw new Error('screen is not visible');
    const before = (await sentMessages(page, '/events')).filter((message) => message.type === 'click').length;
    await page.mouse.click(box.x + box.width / 2, box.y + 10);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const downs = (await sentMessages(page, '/events')).filter((message) => message.type === 'mousedown');
    expect(downs.at(-1)).toMatchObject({ x: 640, y: 400 });
    const ups = (await sentMessages(page, '/events')).filter((message) => message.type === 'mouseup');
    expect(ups.at(-1)).toMatchObject({ x: 640, y: 400 });
    expect((await sentMessages(page, '/events')).filter((message) => message.type === 'click')).toHaveLength(0);
    await expect(page.locator('#inputBridge')).toBeFocused();
    await attachScreenshot(page, test.info(), 'chrome-frame-mapping');
  });

  test('sends hidden-bridge keys, composed CJK text and local clipboard paste', async ({ browser }) => {
    const page = await connectViewer(browser);
    await sendFrame(page);
    const box = await page.locator('#screen').boundingBox();
    if (!box) throw new Error('screen is not visible');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.type('ab');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+v');
    await page.keyboard.press('F5');
    await page.keyboard.press('Control+Alt+7');
    const messages = await sentMessages(page, '/events');
    expect(messages.filter((message) => message.type === 'keydown')).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ key: 'a', code: 'KeyA' }) }),
      expect.objectContaining({ data: expect.objectContaining({ key: '7', code: 'Digit7' }) }),
    ]);
    expect(messages.filter((message) => message.type === 'keyup')).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ key: 'a', code: 'KeyA' }) }),
      expect.objectContaining({ data: expect.objectContaining({ key: '7', code: 'Digit7' }) }),
    ]);
    expect(messages.filter((message) => message.type === 'event')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: { type: 'input', data: { value: 'b' } } }),
        expect.objectContaining({ event: { type: 'input', data: { value: 'b' } } }),
        expect.objectContaining({ event: { type: 'keyPress', data: { key: 'Enter' } } }),
        expect.objectContaining({ event: { type: 'keyPress', data: { key: 'Backspace' } } }),
        expect.objectContaining({ event: { type: 'keyPress', data: { key: 'a', ctrlKey: true } } }),
        expect.objectContaining({ event: { type: 'keyPress', data: { key: 'F5' } } }),
      ])
    );
    expect(messages.filter((message) => message.type === 'paste').at(-1)).toMatchObject({
      data: { text: 'LOCAL CLIPBOARD' },
    });

    await page.locator('#inputBridge').evaluate((element) => {
      const input = element as HTMLTextAreaElement;
      input.dispatchEvent(new CompositionEvent('compositionstart'));
      input.value = '你好';
      input.dispatchEvent(new CompositionEvent('compositionend', { data: '你好' }));
    });
    const finalMessages = await sentMessages(page, '/events');
    expect(finalMessages.filter((message) => message.type === 'event').at(-1)).toMatchObject({
      event: { type: 'input', data: { value: '你好' } },
    });
  });

  test('inserts or replaces visible input and captures remote clipboard', async ({ browser }) => {
    const page = await connectViewer(browser);
    await page.locator('#visibleInput').fill('中文文本');
    await page.locator('#insertTextButton').click();
    await sendResponse(page, 'event', { success: true });
    await expect(page.locator('#inputStatus')).toContainText('插入已发送');
    let messages = await sentMessages(page, '/events');
    expect(messages.filter((message) => message.type === 'event').at(-1)).toMatchObject({
      event: { type: 'input', data: { value: '中文文本' } },
    });

    await page.locator('#visibleInput').fill('replacement');
    await page.locator('#replaceTextButton').click();
    await expect
      .poll(async () => {
        const currentMessages = await sentMessages(page, '/events');
        return currentMessages.filter((message) => message.type === 'event').at(-1);
      })
      .toMatchObject({ event: { type: 'keyPress', data: { key: 'a', ctrlKey: true } } });
    await sendResponse(page, 'event', { success: true });
    await expect
      .poll(async () => {
        const currentMessages = await sentMessages(page, '/events');
        return currentMessages.filter((message) => message.type === 'event').at(-1);
      })
      .toMatchObject({ event: { type: 'input', data: { value: 'replacement' } } });
    await sendResponse(page, 'event', { success: true });
    await expect(page.locator('#inputStatus')).toContainText('替换已发送');
    messages = await sentMessages(page, '/events');
    const eventMessages = messages.filter((message) => message.type === 'event');
    expect(eventMessages.at(-2)).toMatchObject({ event: { type: 'keyPress', data: { key: 'a', ctrlKey: true } } });
    expect(eventMessages.at(-1)).toMatchObject({ event: { type: 'input', data: { value: 'replacement' } } });

    await page.locator('#visibleInput').fill('');
    const eventCountBeforeClear = (await sentMessages(page, '/events')).filter(
      (message) => message.type === 'event'
    ).length;
    await page.locator('#replaceTextButton').click();
    await expect
      .poll(async () => {
        const currentMessages = await sentMessages(page, '/events');
        const eventMessages = currentMessages.filter((message) => message.type === 'event');
        expect(eventMessages.length).toBeGreaterThan(eventCountBeforeClear);
        return eventMessages.at(-1);
      })
      .toMatchObject({ event: { type: 'keyPress', data: { key: 'a', ctrlKey: true } } });
    await sendResponse(page, 'event', { success: true });
    await expect
      .poll(async () => {
        const currentMessages = await sentMessages(page, '/events');
        return currentMessages.filter((message) => message.type === 'event').at(-1);
      })
      .toMatchObject({ event: { type: 'keyPress', data: { key: 'Delete' } } });
    await sendResponse(page, 'event', { success: true });
    await expect(page.locator('#inputStatus')).toContainText('清空已发送');

    await page.locator('#copyRemoteButton').click();
    await expect
      .poll(async () => {
        const currentMessages = await sentMessages(page, '/events');
        return currentMessages.filter((message) => message.type === 'remoteClipboard').at(-1);
      })
      .toMatchObject({ data: { mode: 'copy' } });
    await sendEventsMessage(page, JSON.stringify({ type: 'clipboard', event: { text: 'REMOTE TEXT' } }));
    await expect(page.locator('#clipboardStatus')).toContainText('复制到本地成功');
    expect((await browserState(page)).clipboardText).toBe('REMOTE TEXT');
    await page.locator('#pasteRemoteButton').click();
    await sendResponse(page, 'paste', { success: true, lengthAfter: 11 });
    await expect(page.locator('#clipboardStatus')).toContainText('粘贴成功');
    await page.locator('#clipboardHistoryButton').click();
    await expect(page.locator('#clipboardHistoryPanel')).toBeVisible();
    await expect(page.locator('.clipboard-item').first()).toContainText('REMOTE TEXT');
  });

  test('controls zoom, sends heartbeats and exposes a clear reconnect state', async ({ browser }) => {
    const page = await connectViewer(browser);
    await sendFrame(page);
    await page.locator('#viewport').evaluate((element) => {
      element.style.position = 'fixed';
      element.style.inset = '0';
      element.style.zIndex = '20';
      element.style.width = '800px';
      element.style.height = '800px';
    });
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control');
    await expect(page.locator('#zoomResetButton')).toHaveText('110%');
    await page.locator('#zoomOutButton').click();
    await page.locator('#zoomOutButton').click();
    await page.locator('#zoomOutButton').click();
    await page.locator('#zoomOutButton').click();
    await page.locator('#zoomOutButton').click();
    await page.locator('#zoomOutButton').click();
    await expect(page.locator('#zoomResetButton')).toHaveText('50%');
    await expect(page.locator('#screen')).toHaveCSS('zoom', /(0\.5|50%)/);

    await page.waitForTimeout(2100);
    const stats = (await sentMessages(page, '/stream')).filter((message) => message.type === 'streamStats');
    expect(stats.length).toBeGreaterThan(0);
    expect(stats.at(-1)?.stats).toMatchObject({ fps: expect.any(Number), kbps: expect.any(Number) });

    const initialSocketCount = (await browserState(page)).sockets.length;
    await page.locator('#streamStatus').evaluate(() => undefined);
    await page.evaluate(() => {
      const state = window as unknown as {
        __chromeSockets?: Array<{ url: string; close?: (code?: number, reason?: string) => void }>;
      };
      state.__chromeSockets?.find((socket) => socket.url.includes('/stream'))?.close?.(1006, 'disconnected');
    });
    await expect(page.locator('#streamStatus')).toContainText('已关闭 1006');
    await expect(page.locator('#alertStatus')).toContainText('连接断开');
    await expect(page.locator('#reconnectButton')).toBeEnabled();
    await page.locator('#reconnectButton').click();
    const state = await browserState(page);
    expect(state.sockets.length).toBe(initialSocketCount + 2);
    await expect(page.locator('#streamStatus')).toHaveText('Stream: 已连接');
    await expect(page.locator('#eventsStatus')).toHaveText('Events: 已连接');
  });
});
