import { test, expect, type Page } from 'playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const VIEWER_URL = pathToFileURL(join(process.cwd(), 'public', 'browser-viewer', 'index.html')).toString();

async function installFakeViewerWebSockets(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const sockets: Array<Record<string, unknown>> = [];
    (window as unknown as { __viewerSockets: unknown }).__viewerSockets = sockets;

    class FakeWebSocket {
      static OPEN = 1;
      static CLOSED = 3;

      url: string;
      binaryType = 'arraybuffer';
      readyState = FakeWebSocket.OPEN;
      bufferedAmount = 0;
      sent: string[] = [];
      onopen: ((_event?: unknown) => void) | null = null;
      onmessage: ((_event: { data: unknown }) => void) | null = null;
      onerror: ((_event?: unknown) => void) | null = null;
      onclose: ((_event?: unknown) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        sockets.push(this as unknown as Record<string, unknown>);
        setTimeout(() => this.onopen?.({ type: 'open' }), 0);
      }

      send(data: string): void {
        this.sent.push(data);
      }

      close(): void {
        this.readyState = FakeWebSocket.CLOSED;
      }

      addEventListener(type: string, listener: (_event?: unknown) => void): void {
        const key = `on${type}` as keyof this;
        this[key] = listener as never;
      }

      removeEventListener(type: string): void {
        const key = `on${type}` as keyof this;
        this[key] = null as never;
      }
    }

    window.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  });
}

async function eventSocketSent(page: Page): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(() => {
    const sockets = (
      window as unknown as {
        __viewerSockets: Array<{ url: string; sent: string[] }>;
      }
    ).__viewerSockets;
    const eventSocket = sockets.find((socket) => socket.url.includes('/events'));
    if (!eventSocket) return [];
    return eventSocket.sent.map((message) => JSON.parse(message) as Record<string, unknown>);
  });
}

test.describe('browser viewer H5 controls', () => {
  let page: Page;

  // 这组用例断言的是旧版 H5 viewer 的手机工具栏（#bv-mobile-bar、远程键盘按钮），
  // 这些元素只在手机 UA / 窄视口下渲染，所以在 PC 项目（desktop-chrome）上整组跳过。
  test.beforeEach(({ browserName }, testInfo) => {
    expect(browserName).toBe('chromium');
    test.skip(testInfo.project.use.hasTouch !== true, 'H5 viewer 的手机工具栏只在手机项目 mobile-chrome 上渲染');
  });

  test.beforeEach(async ({ browser }, testInfo) => {
    page = await browser.newPage();
    await installFakeViewerWebSockets(page);
    await page.goto(`${VIEWER_URL}?sessionId=e2e-mobile-session`);
    await expect(page.locator('#viewer-container')).toBeVisible();
    await expect(page.getByTitle('远程键盘')).toBeVisible();
    await expect(page.getByTitle('切换虚拟光标 / 直接触控')).toHaveText('虚拟');
    await expect(page.locator('#bv-mobile-status')).toHaveText('已连接');
    await expect(page.locator('#bv-mobile-bar')).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('h5-connected.png'),
      fullPage: false,
    });
    await testInfo.attach('h5-connected', {
      path: testInfo.outputPath('h5-connected.png'),
      contentType: 'image/png',
    });
  });

  test.afterEach(async () => {
    await page?.close();
  });

  test('renders mobile navigation, tab bar and a default tab', async () => {
    await expect(page.getByPlaceholder('输入网址...')).toBeVisible();
    await expect(page.getByTitle('新建标签页')).toBeVisible();
    await expect(page.locator('#bv-tab-bar')).toContainText('当前页面');

    await page.evaluate(() => {
      const sockets = (
        window as unknown as {
          __viewerSockets: Array<{ url: string; onmessage: ((_event: { data: unknown }) => void) | null }>;
        }
      ).__viewerSockets;
      const eventSocket = sockets.find((socket) => socket.url.includes('/events'));
      eventSocket?.onmessage?.({
        data: JSON.stringify({
          type: 'tabList',
          tabs: [
            { id: 'tab-1', title: 'OpenAI', url: 'https://openai.com', active: true },
            { id: 'tab-2', title: 'Example', url: 'https://example.com', active: false },
          ],
        }),
      });
    });

    const tabBar = page.locator('#bv-tab-bar');
    await expect(tabBar).toContainText('OpenAI');
    await expect(tabBar).toContainText('Example');
    await expect(tabBar.locator('div', { hasText: 'OpenAI' })).toBeVisible();
  });

  test('keeps toolbar controls usable on a narrow mobile viewport', async () => {
    const keyboardButton = page.locator('#bv-mobile-bar button[title="远程键盘"]');
    const keyboardBox = await keyboardButton.boundingBox();
    const urlBox = await page.locator('#bv-mobile-bar form input').boundingBox();
    const toolbarMetrics = await page.locator('#bv-mobile-bar').evaluate((bar) => ({
      clientWidth: bar.clientWidth,
      scrollWidth: bar.scrollWidth,
    }));

    expect(keyboardBox?.width).toBeGreaterThanOrEqual(32);
    expect(keyboardBox?.height).toBeGreaterThanOrEqual(32);
    expect(urlBox?.width).toBeGreaterThanOrEqual(220);
    expect(toolbarMetrics.scrollWidth).toBeLessThanOrEqual(toolbarMetrics.clientWidth);

    const cursorMetrics = await page.locator('#bv-cursor-button').evaluate((button) => {
      const cursorRect = button.getBoundingClientRect();
      const containerRect = button.closest('#viewer-container')?.getBoundingClientRect();
      return {
        width: cursorRect.width,
        height: cursorRect.height,
        insideContainer: Boolean(
          containerRect && cursorRect.bottom <= containerRect.bottom + 1 && cursorRect.right <= containerRect.right + 1
        ),
      };
    });
    expect(cursorMetrics.width).toBeGreaterThanOrEqual(40);
    expect(cursorMetrics.height).toBeGreaterThanOrEqual(24);
    expect(cursorMetrics.insideContainer).toBe(true);
  });

  test('switches between virtual cursor and direct touch modes', async () => {
    const touchModeButton = page.getByTitle('切换虚拟光标 / 直接触控');
    await touchModeButton.click();

    await expect(touchModeButton).toHaveText('直触');
    await expect(page.locator('#bv-cursor-layer > div')).toBeHidden();

    const messages = await eventSocketSent(page);
    expect(messages.at(-1)).toMatchObject({
      type: 'updateConfig',
      data: { interactionMode: 'touch', touchMode: 'touch' },
    });

    await touchModeButton.click();
    await expect(touchModeButton).toHaveText('虚拟');
    expect((await eventSocketSent(page)).at(-1)).toMatchObject({
      type: 'updateConfig',
      data: { interactionMode: 'general_navigation', touchMode: 'touchpad' },
    });
  });

  test('opens the remote keyboard and sends text to the event channel', async () => {
    const keyboardPanel = page.locator('#bv-remote-keyboard');
    await expect(keyboardPanel).toBeHidden();

    await page.getByTitle('远程键盘').click();
    await expect(keyboardPanel).toBeVisible();
    await expect(keyboardPanel).toContainText('远程键盘');

    await keyboardPanel.getByPlaceholder('输入文本后发送到远端').fill('héllo中文');
    await keyboardPanel.getByRole('button', { name: '发送' }).click();

    const messages = await eventSocketSent(page);
    expect(messages.at(-1)).toMatchObject({
      type: 'event',
      event: { type: 'input', data: { value: 'héllo中文' } },
    });

    await page.screenshot({
      path: 'test-results/browser-viewer-h5-keyboard.png',
      fullPage: false,
    });
  });
});
