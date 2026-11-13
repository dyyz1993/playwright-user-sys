import { test, expect, type Page } from 'playwright/test';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

type ProxyServiceLike = {
  start(): void;
  stop(): Promise<void>;
};

let server: http.Server;
let baseUrl: string;
let proxy: ProxyServiceLike;
let proxyPort = 0;
let sessionId: string;
let remotePage: any;
let stopBrowser: () => Promise<void>;

async function startStaticServer(): Promise<void> {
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
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Static server did not expose a port');
  baseUrl = `http://127.0.0.1:${address.port}`;
}

async function screenPoint(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  await page.locator('#screen').evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'center' }));
  const box = await page.locator('#screen').boundingBox();
  if (!box) throw new Error('Remote screen frame is not visible');
  const scale = Math.min(box.width / 1280, box.height / 800);
  const renderedWidth = 1280 * scale;
  const renderedHeight = 800 * scale;
  return {
    x: box.x + (box.width - renderedWidth) / 2 + x * scale,
    y: box.y + (box.height - renderedHeight) / 2 + y * scale,
  };
}

async function centerOf(page: Page, selector: string): Promise<{ x: number; y: number }> {
  return page.evaluate((targetSelector: string) => {
    const element = document.querySelector(targetSelector) as HTMLElement;
    const bounds = element.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
  }, selector);
}

async function clickRemotePoint(page: Page, x: number, y: number): Promise<void> {
  const point = await screenPoint(page, x, y);
  await page.mouse.click(point.x, point.y);
}

async function remoteText(page: Page, selector: string): Promise<string> {
  return page.evaluate((targetSelector: string) => {
    const element = document.querySelector(targetSelector);
    return (
      (element as HTMLInputElement | HTMLTextAreaElement | HTMLElement).textContent ??
      (element as HTMLInputElement | HTMLTextAreaElement).value ??
      ''
    );
  }, selector);
}

async function remoteActionText(page: Page, selector: string, expected: string) {
  await expect.poll(async () => remoteText(page, selector), { timeout: 10_000 }).toContain(expected);
}

async function remoteInputValue(page: Page, selector: string): Promise<string> {
  return page.evaluate((targetSelector: string) => {
    const element = document.querySelector(targetSelector) as HTMLInputElement | HTMLTextAreaElement;
    return element.value;
  }, selector);
}

async function openViewer(browser: import('playwright/test').Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
  const page = await context.newPage();
  page.on('requestfailed', (request) => {
    if (!request.url().startsWith('blob:')) {
      console.log('viewer request failed', request.url(), request.failure()?.errorText);
    }
  });
  await page.goto(
    `${baseUrl}/public/chrome-viewer/index.html?sessionId=${encodeURIComponent(sessionId)}&token=integration&wsHost=127.0.0.1:${proxyPort}&autoConnect=1`
  );
  await expect(page.locator('#streamStatus')).toHaveText('Stream: 已连接');
  await expect(page.locator('#eventsStatus')).toHaveText('Events: 已连接');
  await expect(page.locator('#screen')).toBeVisible();
  await expect(page.locator('#frameStatus')).toContainText('1280×800');
  await expect(page.locator('.chrome-tab.active')).toContainText('Chrome viewer interaction target');
  return page;
}

test.describe('Chrome viewer controls a real remote browser', () => {
  test.describe.configure({ retries: 2 });
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    process.env.CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    process.env.MAX_SESSIONS = '10';

    const { ProxyService } = await import('../../src/machine/proxy.service.js');
    const { loadConfig } = await import('../../src/machine/config.js');
    const { browserService } = await import('../../src/machine/browser.service.js');

    await startStaticServer();
    proxy = new ProxyService({ ...loadConfig(), proxyPort: 0 }) as unknown as ProxyServiceLike;
    proxy.start();
    const proxyServer = (proxy as unknown as { server: http.Server }).server;
    await expect.poll(() => proxyServer.listening).toBe(true);
    const address = proxyServer.address();
    if (!address || typeof address === 'string') throw new Error('Machine proxy did not expose a port');
    proxyPort = address.port;

    sessionId = randomUUID();
    const instance = await browserService.launchBrowser(sessionId, {
      viewport: { width: 1280, height: 800 },
      fingerprintOptions: { enabled: false },
      userDataDir: join(tmpdir(), `chrome-viewer-real-${sessionId}`),
    });
    const browser = browserService.getSessionBrowser(sessionId);
    if (!browser) throw new Error('Remote browser did not start');
    remotePage = (await browser.pages())[0];
    await remotePage.setViewport({ width: 1280, height: 800 });
    await remotePage.goto(`${baseUrl}/tests/e2e/fixtures/chrome-interaction-target.html`, {
      waitUntil: 'domcontentloaded',
    });
    stopBrowser = async () => {
      await browserService.closeBrowser(sessionId);
      browserService.stopActivityReporting();
    };
    void instance;
  });

  test.afterAll(async () => {
    if (stopBrowser) await stopBrowser();
    if (proxy) await proxy.stop();
    if (server) await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  test('clicks, drags, moves a slider, types and synchronizes both clipboard directions', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(120_000);
    const page = await openViewer(browser);

    // 1. A local click through the streamed picture changes real remote DOM.
    const clickAt = await centerOf(remotePage, '#clickTarget');
    await clickRemotePoint(page, clickAt.x, clickAt.y);
    await remoteActionText(remotePage, '#clickLog', 'clicks 1');

    // 2. A local drag moves the real remote handle and records its released position.
    const dragStart = await centerOf(remotePage, '#dragThumb');
    const dragFrom = await screenPoint(page, dragStart.x, dragStart.y);
    const dragTo = await screenPoint(page, dragStart.x + 140, dragStart.y);
    await page.mouse.move(dragFrom.x, dragFrom.y);
    await page.mouse.down();
    await page.mouse.move((dragFrom.x + dragTo.x) / 2, dragFrom.y, { steps: 6 });
    await page.waitForTimeout(30);
    await page.mouse.move(dragTo.x, dragTo.y, { steps: 6 });
    await page.waitForTimeout(30);
    await page.mouse.move(dragTo.x, dragTo.y);
    await page.waitForTimeout(30);
    await page.mouse.up();
    await remoteActionText(remotePage, '#dragLog', 'drag 180');

    // 3. A local drag moves a real remote slider and commits a numeric value.
    await page.evaluate(() => window.scrollTo(0, 520));
    await page.waitForTimeout(100);
    const sliderStart = await centerOf(remotePage, '#sliderThumb');
    const sliderFrom = await screenPoint(page, sliderStart.x, sliderStart.y);
    const sliderTo = await screenPoint(page, sliderStart.x + 176, sliderStart.y);
    await page.mouse.move(sliderFrom.x, sliderFrom.y);
    await page.mouse.down();
    await page.mouse.move(sliderTo.x, sliderTo.y, { steps: 8 });
    await page.waitForTimeout(30);
    await page.mouse.move(sliderTo.x, sliderTo.y);
    await page.waitForTimeout(30);
    await page.mouse.up();
    await remoteActionText(remotePage, '#sliderLog', 'value ');
    const sliderValue = Number.parseInt((await remoteText(remotePage, '#sliderLog')).replace(/[^\d]/g, ''), 10);
    expect(sliderValue).toBeGreaterThanOrEqual(45);
    expect(sliderValue).toBeLessThanOrEqual(65);

    // 4. Physical keyboard input lands in the focused remote field.
    const inputAt = await centerOf(remotePage, '#remote-input');
    await clickRemotePoint(page, inputAt.x, inputAt.y);
    await page.keyboard.type('typed-123');
    await expect
      .poll(async () => remoteInputValue(remotePage, '#remote-input'), { timeout: 10_000 })
      .toBe('initialtyped-123');
    await remoteActionText(remotePage, '#inputValue', 'input initialtyped-123');

    // 5. The visible CJK input panel sends through the server input API.
    await page.locator('#visibleInput').fill('中文插入');
    await page.locator('#insertTextButton').click();
    await expect
      .poll(async () => remoteInputValue(remotePage, '#remote-input'), { timeout: 10_000 })
      .toBe('initialtyped-123中文插入');

    // 6. Local clipboard paste inserts into the focused remote field.
    await page.evaluate(() => navigator.clipboard.writeText('PASTED-PAYLOAD'));
    await page.locator('#pasteRemoteButton').click();
    await expect
      .poll(async () => remoteInputValue(remotePage, '#remote-input'), { timeout: 10_000 })
      .toContain('PASTED-PAYLOAD');
    await expect(page.locator('#clipboardStatus')).toContainText('粘贴成功');

    // 7. Remote Ctrl+A/Copy reaches the remote copy event and then the local clipboard.
    await page.evaluate(() => window.scrollTo(0, 760));
    await page.waitForTimeout(100);
    const copyAt = await centerOf(remotePage, '#copyArea');
    await clickRemotePoint(page, copyAt.x, copyAt.y);
    await expect
      .poll(async () => remotePage.evaluate(() => window.getSelection()?.toString() ?? ''), { timeout: 10_000 })
      .toContain('REMOTE CLIPBOARD PAYLOAD');
    await page.locator('#copyRemoteButton').click();
    await expect(page.locator('#clipboardStatus')).toContainText('复制到本地成功');
    await expect(async () => {
      const clipboardText = await remotePage.evaluate(() => window.__clipboardContent || '');
      expect(clipboardText).toContain('REMOTE CLIPBOARD PAYLOAD');
    }).toPass({ timeout: 5_000 });

    // 8. Clipboard history can show and resend remote copied text.
    await page.locator('#clipboardHistoryButton').click();
    await expect(page.locator('#clipboardHistoryPanel')).toBeVisible();
    await expect(page.locator('.clipboard-item').first()).toContainText('REMOTE CLIPBOARD PAYLOAD');

    // 9. Raw WASD edges and modified combinations reach the remote page.
    await clickRemotePoint(page, inputAt.x, inputAt.y);
    await page.keyboard.down('w');
    await page.keyboard.up('w');
    await expect.poll(async () => remoteText(remotePage, '#keyHistory'), { timeout: 10_000 }).toContain('keydown w');
    await page.keyboard.down('d');
    await page.keyboard.up('d');
    await expect.poll(async () => remoteText(remotePage, '#keyHistory'), { timeout: 10_000 }).toContain('keyup d');
    await page.keyboard.press('Control+Alt+7');
    await expect.poll(async () => remoteText(remotePage, '#comboLog'), { timeout: 10_000 }).toContain('Control+Alt+7');
    await expect
      .poll(async () => remoteText(remotePage, '#keyHistory'), { timeout: 10_000 })
      .toContain('Control+Alt+7');

    const screenshotPath = testInfo.outputPath('chrome-real-actions.png');
    await page.screenshot({ path: screenshotPath, fullPage: false });
    await testInfo.attach('chrome-real-actions', { path: screenshotPath, contentType: 'image/png' });
    await page.context().close();
  });

  test('native dialogs route through viewer controls', async ({ browser }) => {
    const page = await openViewer(browser);

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);
    const alertAt = await centerOf(remotePage, '#alertButton');
    await clickRemotePoint(page, alertAt.x, alertAt.y);
    await expect(page.locator('#remoteDialogOverlay')).toBeVisible();
    await expect(page.locator('#remoteDialogMessage')).toContainText('REMOTE ALERT');
    await page.locator('#remoteDialogAccept').evaluate((element) => (element as HTMLButtonElement).click());
    await expect(page.locator('#remoteDialogOverlay')).toBeHidden();
    await page.waitForTimeout(150);
    await remoteActionText(remotePage, '#dialogOutput', 'alert accepted');

    const confirmAt = await centerOf(remotePage, '#confirmButton');
    await clickRemotePoint(page, confirmAt.x, confirmAt.y);
    await expect(page.locator('#remoteDialogOverlay')).toBeVisible();
    await page.locator('#remoteDialogDismiss').evaluate((element) => (element as HTMLButtonElement).click());
    await expect(page.locator('#remoteDialogOverlay')).toBeHidden();
    await page.waitForTimeout(150);
    await remoteActionText(remotePage, '#dialogOutput', 'confirm false');

    const promptAt = await centerOf(remotePage, '#promptButton');
    await clickRemotePoint(page, promptAt.x, promptAt.y);
    await expect(page.locator('#remoteDialogPrompt')).toBeVisible();
    await page.locator('#remoteDialogPrompt').fill('REMOTE-PROMPT-VALUE');
    await page.locator('#remoteDialogAccept').evaluate((element) => (element as HTMLButtonElement).click());
    await expect(page.locator('#remoteDialogOverlay')).toBeHidden();
    await page.waitForTimeout(150);
    await remoteActionText(remotePage, '#dialogOutput', 'prompt REMOTE-PROMPT-VALUE');
    await page.context().close();
  });

  test('native form controls and remote file chooser stay usable', async ({ browser }, testInfo) => {
    const page = await openViewer(browser);

    const selectAt = await centerOf(remotePage, '#remote-select');
    await clickRemotePoint(page, selectAt.x, selectAt.y);
    await expect(page.locator('#formControlPanel')).toBeVisible();
    await expect(page.locator('#remoteSelectControl')).toBeVisible();
    await page.locator('#remoteSelectControl').selectOption('green');
    await remoteActionText(remotePage, '#selectOutput', 'select green');

    const colorAt = await centerOf(remotePage, '#remote-color');
    await clickRemotePoint(page, colorAt.x, colorAt.y);
    await expect(page.locator('#remoteColorControl')).toBeVisible();
    await page.locator('#remoteColorControl').fill('#34c759');
    await remoteActionText(remotePage, '#colorOutput', 'color #34c759');

    const uploadAt = await centerOf(remotePage, '#openFilePicker');
    await clickRemotePoint(page, uploadAt.x, uploadAt.y);
    await remoteActionText(remotePage, '#clickLog', 'target remote-file');
    await expect(page.locator('#uploadPanel')).toBeVisible();
    await page
      .locator('#uploadFileInput')
      .setInputFiles({ name: 'upload-me.txt', mimeType: 'text/plain', buffer: Buffer.from('REMOTE-UPLOAD-PAYLOAD') });
    await page.locator('#uploadConfirmButton').click();
    await remoteActionText(remotePage, '#uploadOutput', 'upload-me.txt:REMOTE-UPLOAD-PAYLOAD');

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator('#chromeWindow')).toBeVisible();
    await page.locator('#chromeWindow').screenshot({ path: 'test-results/chrome-viewer-real-full-ui.png' });

    const screenshotPath = testInfo.outputPath('chrome-real-forms.png');
    await page.screenshot({ path: screenshotPath, fullPage: false });
    await testInfo.attach('chrome-real-forms', { path: screenshotPath, contentType: 'image/png' });
    await page.context().close();
  });

  test('finds in-page text', async ({ browser }) => {
    const page = await openViewer(browser);

    await page.locator('#findButton').click();
    await page.locator('#pageFindInput').fill('needle');
    await page.keyboard.press('Enter');
    await expect(page.locator('#pageFindStatus')).toHaveText('第 1 / 1 个匹配');
    await expect
      .poll(async () => remotePage.evaluate(() => window.getSelection()?.toString() || ''), { timeout: 10_000 })
      .toContain('NEEDLE');

    await page.context().close();
  });
});
