import { test as base, expect, type BrowserContext, type CDPSession, type Page, type TestInfo } from 'playwright/test';
import http from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

/**
 * viewer 真实链路的公共部分：
 * - 进程内起 ProxyService（/ws/<sessionId>/stream、/events）和静态服务器（viewer 页面 + 远程测试页）
 * - 每条用例起一个真实的远程 Chrome 会话
 * - viewer 页面开在 Playwright 项目自带的 context 里（视口 / UA / 触摸能力全部沿用项目配置，测试里不覆盖）
 * - 输入抽象 ViewerInput：context 有触摸 → CDP 触摸事件；否则 → 鼠标
 */

type ProxyServiceLike = {
  start(): void;
  stop(): Promise<void>;
};

export type Point = {
  x: number;
  y: number;
};

export type RemotePoint = Point & {
  /** viewer 画面上 1 个 CSS 像素对应多少远程像素（坐标取整带来的误差上限按它算） */
  scale: number;
  /** 取整误差上限（远程像素）：起点和终点各差半个 viewer 像素 */
  tolerance: number;
};

export type EdgeOptions = {
  button?: 'left' | 'middle' | 'right';
  modifiers?: Array<'Shift' | 'Control' | 'Alt' | 'Meta'>;
};

export type RealMachine = {
  baseUrl: string;
  proxyPort: number;
};

export type RealRemote = {
  sessionId: string;
  baseUrl: string;
  proxyPort: number;
  /** 远程浏览器里的页面（puppeteer-core 的 Page） */
  page: any;
  /** 远程浏览器里的全部页面 */
  pages(): Promise<any[]>;
};

export type RealViewer = {
  page: Page;
  input: ViewerInput;
  remote: RealRemote;
  viewerUrl: string;
  /** viewer 页面上 WebSocket 的文本帧收发记录，用例失败时打印 */
  traffic: string[];
  /** 这条用例实际用的输入方式：touch（CDP 触摸）或 mouse */
  inputMode: 'touch' | 'mouse';
  /** 把远程坐标系里的点换算成 viewer 视口坐标 */
  screenPoint: (remoteX: number, remoteY: number) => Promise<RemotePoint>;
  /** 远程页面里某个元素中心的远程坐标 */
  remoteCenter: (selector: string) => Promise<Point>;
};

type Fixtures = {
  machine: RealMachine;
  remote: RealRemote;
  viewer: RealViewer;
};

const CDP_MODIFIERS: Record<'Shift' | 'Control' | 'Alt' | 'Meta', number> = {
  Alt: 1,
  Control: 2,
  Meta: 4,
  Shift: 8,
};

function modifierMask(modifiers: EdgeOptions['modifiers']): number {
  return (modifiers ?? []).reduce((mask, modifier) => mask + CDP_MODIFIERS[modifier], 0);
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

export class ViewerInput {
  readonly mode: 'touch' | 'mouse';

  /** 按住状态下手指 / 鼠标当前所在的位置 */
  private position: Point | null = null;

  private constructor(
    private readonly page: Page,
    mode: 'touch' | 'mouse',
    private readonly cdp: CDPSession | null
  ) {
    this.mode = mode;
  }

  static async create(page: Page): Promise<ViewerInput> {
    const hasTouch = await page.evaluate(() => navigator.maxTouchPoints > 0);
    const cdp = hasTouch ? await page.context().newCDPSession(page) : null;
    return new ViewerInput(page, hasTouch ? 'touch' : 'mouse', cdp);
  }

  get isTouch(): boolean {
    return this.mode === 'touch';
  }

  /** 触摸屏没有鼠标滚轮 */
  get supportsWheel(): boolean {
    return this.mode === 'mouse';
  }

  /** 触摸屏没有悬停 */
  get supportsHover(): boolean {
    return this.mode === 'mouse';
  }

  private async touch(type: 'touchStart' | 'touchMove' | 'touchEnd', point?: Point, modifiers = 0): Promise<void> {
    if (!this.cdp) throw new Error('CDP session is only available for touch contexts');
    await this.cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: point ? [{ x: point.x, y: point.y, radiusX: 4, radiusY: 4, force: 1, id: 1 }] : [],
      modifiers,
    });
  }

  private async glide(from: Point, to: Point, steps: number): Promise<void> {
    for (let step = 1; step <= steps; step += 1) {
      const next = {
        x: from.x + ((to.x - from.x) * step) / steps,
        y: from.y + ((to.y - from.y) * step) / steps,
      };
      if (this.mode === 'mouse') {
        await this.page.mouse.move(next.x, next.y);
      } else {
        await this.touch('touchMove', next);
      }
      this.position = next;
      // viewer 对 pointermove 有 24ms 节流，每步留出时间让节流后的位置真的发出去
      await sleep(16);
    }
  }

  async down(point: Point, options: EdgeOptions = {}): Promise<void> {
    if (this.mode === 'mouse') {
      if (options.button && options.button !== 'left') throw new Error('left button only for press/drag');
      await this.page.mouse.move(point.x, point.y);
      await this.page.mouse.down();
    } else {
      await this.touch('touchStart', point, modifierMask(options.modifiers));
    }
    this.position = point;
  }

  /** 按住的状态下移动到某个点（分步，给节流留时间） */
  async moveTo(point: Point, steps = 1): Promise<void> {
    await this.glide(this.position ?? point, point, steps);
  }

  async up(point: Point): Promise<void> {
    if (this.mode === 'mouse') {
      await this.page.mouse.move(point.x, point.y);
      await this.page.mouse.up();
    } else {
      await this.touch('touchEnd');
    }
    this.position = null;
  }

  /** 按下 → 分步移动 → 抬起 */
  async drag(from: Point, to: Point, options: EdgeOptions = {}, steps = 8): Promise<void> {
    await this.down(from, options);
    await this.glide(from, to, steps);
    await sleep(40);
    await this.up(to);
  }

  async click(point: Point, options: EdgeOptions = {}): Promise<void> {
    if (this.mode === 'mouse') {
      // 鼠标的修饰键就是物理按住 Shift / Ctrl / Alt / Meta
      for (const modifier of options.modifiers ?? []) await this.page.keyboard.down(modifier);
      try {
        await this.page.mouse.click(point.x, point.y, { button: options.button ?? 'left' });
      } finally {
        for (const modifier of options.modifiers ?? []) await this.page.keyboard.up(modifier);
      }
      return;
    }
    if (options.button && options.button !== 'left') throw new Error('use longPress for the context menu on touch');
    await this.touch('touchStart', point, modifierMask(options.modifiers));
    await sleep(40);
    await this.touch('touchEnd');
    this.position = null;
  }

  async doubleClick(point: Point): Promise<void> {
    if (this.mode === 'mouse') {
      await this.page.mouse.dblclick(point.x, point.y);
      return;
    }
    await this.click(point);
    await sleep(80);
    await this.click(point);
  }

  /**
   * 长按：按住不动一段时间。viewer 会把「按住 550ms、位移小于 8px」的单指触摸转成右键，
   * 所以手机上的长按等价于 PC 的右键。holdMs 要明显大于 550ms，让手势一定触发。
   */
  async longPress(point: Point, holdMs = 700): Promise<void> {
    if (this.mode !== 'touch') throw new Error('touch input has no long press, use rightClick instead');
    await this.touch('touchStart', point);
    await sleep(holdMs);
    await this.touch('touchEnd');
    this.position = null;
  }

  /** 右键：鼠标是右键单击，触摸是长按 */
  async rightClick(point: Point): Promise<void> {
    if (this.mode === 'mouse') {
      await this.page.mouse.click(point.x, point.y, { button: 'right' });
      return;
    }
    await this.longPress(point);
  }

  /**
   * 双指按下并一起拖动：按真实姿势先落第一根、隔一小会儿落第二根，两根保持水平间距一起移动，一起抬起。
   * CDP 的 touchPoints 是「当前全部触点」：touchStart 列表里新增的点会按下（已在按的不重按），
   * touchMove 移动列表里的全部点，touchEnd 空列表抬起全部。
   */
  async twoFingerDrag(from: Point, to: Point, steps = 8, separation = 60): Promise<void> {
    if (this.mode !== 'touch' || !this.cdp) throw new Error('twoFingerDrag is only available on touch contexts');
    const half = separation / 2;
    const fingersAt = (point: Point) => [
      { x: point.x - half, y: point.y, radiusX: 4, radiusY: 4, force: 1, id: 0 },
      { x: point.x + half, y: point.y, radiusX: 4, radiusY: 4, force: 1, id: 1 },
    ];
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [fingersAt(from)[0]] });
    this.position = from;
    await sleep(80);
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingersAt(from) });
    await sleep(40);
    for (let step = 1; step <= steps; step += 1) {
      const next = {
        x: from.x + ((to.x - from.x) * step) / steps,
        y: from.y + ((to.y - from.y) * step) / steps,
      };
      await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingersAt(next) });
      // viewer 按两指中点的位移转发 wheel，给机器端留出处理间隔
      await sleep(24);
    }
    await sleep(40);
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    this.position = null;
  }

  /**
   * 在一个点上滚一段：鼠标用滚轮（和 wheel 等价）；触摸用双指拖过该点。
   * deltaY 和 wheel 同号：正 = 内容向下滚。双指的中点扫过 point，保证开头一段落在目标元素上。
   */
  async scrollBy(point: Point, deltaY: number, steps = 8): Promise<void> {
    if (this.mode === 'mouse') {
      await this.page.mouse.move(point.x, point.y);
      await this.page.mouse.wheel(0, deltaY);
      return;
    }
    await this.twoFingerDrag({ x: point.x, y: point.y + deltaY / 2 }, { x: point.x, y: point.y - deltaY / 2 }, steps);
  }

  async hover(point: Point): Promise<void> {
    if (this.mode !== 'mouse') throw new Error('touch input cannot hover');
    await this.page.mouse.move(point.x, point.y, { steps: 4 });
  }

  async wheel(point: Point, deltaX: number, deltaY: number): Promise<void> {
    if (this.mode !== 'mouse') throw new Error('touch input has no wheel');
    await this.page.mouse.move(point.x, point.y);
    await this.page.mouse.wheel(deltaX, deltaY);
  }

  /**
   * 输入法上屏：先开始合成（compositionstart / compositionupdate），再把最终的文字提交
   * （compositionend + input）。只有触摸（手机）项目用得上。
   */
  async commitImeComposition(composing: string, commit: string): Promise<void> {
    if (!this.cdp) throw new Error('IME composition is only driven on touch contexts');
    await this.cdp.send('Input.imeSetComposition', {
      text: composing,
      selectionStart: composing.length,
      selectionEnd: composing.length,
    });
    await sleep(60);
    await this.cdp.send('Input.insertText', { text: commit });
  }

  /** 环境自带的指针点一下 viewer 自己的控件（手机用触摸，PC 用鼠标） */
  async tapControl(selector: string): Promise<void> {
    if (this.mode === 'mouse') await this.page.locator(selector).click();
    else await this.page.locator(selector).tap();
  }
}

async function startStaticServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const contentTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
  };
  const server = http.createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url ?? '/', `http://${request.headers.host}`);
      if (requestUrl.pathname === '/remote-download.txt') {
        response.writeHead(200, {
          'content-type': 'text/plain',
          'content-disposition': 'attachment; filename="remote-download.txt"',
        });
        response.end('REMOTE-DOWNLOAD-PAYLOAD');
        return;
      }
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
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

export function makeScreenMapper(
  page: Page,
  selector: string
): (remoteX: number, remoteY: number) => Promise<RemotePoint> {
  return async (remoteX, remoteY) => {
    await page.locator(selector).evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'center' }));
    const box = await page.locator(selector).boundingBox();
    if (!box) throw new Error(`Remote screen frame ${selector} is not visible`);
    // 和 viewer 的 mapRemotePoint 同一个公式：按 #screen 的实际渲染尺寸算，不假设视口大小。
    // 画面是逐帧换 src 的，量的时候可能正好碰上一帧还没解码完，等它有尺寸了再算
    const readMetrics = () =>
      page.locator(selector).evaluate((element) => {
        const image = element as HTMLImageElement;
        const bounds = image.getBoundingClientRect();
        const safeWidth = image.naturalWidth || 1;
        const safeHeight = image.naturalHeight || 1;
        return {
          scale: Math.min(bounds.width / safeWidth, bounds.height / safeHeight),
          naturalWidth: image.naturalWidth,
          naturalHeight: image.naturalHeight,
        };
      });
    let metrics = await readMetrics();
    await expect
      .poll(
        async () => {
          metrics = await readMetrics();
          return Boolean(metrics.naturalWidth && metrics.naturalHeight);
        },
        { timeout: 10_000 }
      )
      .toBe(true);
    const renderedWidth = metrics.naturalWidth * metrics.scale;
    const renderedHeight = metrics.naturalHeight * metrics.scale;
    return {
      x: box.x + (box.width - renderedWidth) / 2 + remoteX * metrics.scale,
      y: box.y + (box.height - renderedHeight) / 2 + remoteY * metrics.scale,
      scale: metrics.scale,
      tolerance: Math.ceil(1 / metrics.scale) + 1,
    };
  };
}

export async function remoteCenterOf(remotePage: any, selector: string): Promise<Point> {
  return remotePage.evaluate((targetSelector: string) => {
    const element = document.querySelector(targetSelector) as HTMLElement;
    if (!element) throw new Error(`Remote page has no element ${targetSelector}`);
    const bounds = element.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
  }, selector);
}

export async function remoteText(remotePage: any, selector: string): Promise<string> {
  return remotePage.evaluate((targetSelector: string) => {
    const element = document.querySelector(targetSelector);
    return (
      (element as HTMLInputElement | HTMLTextAreaElement | HTMLElement).textContent ??
      (element as HTMLInputElement | HTMLTextAreaElement).value ??
      ''
    );
  }, selector);
}

export async function expectRemoteText(remotePage: any, selector: string, expected: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          return await remoteText(remotePage, selector);
        } catch {
          return '';
        }
      },
      { timeout: 10_000 }
    )
    .toContain(expected);
}

export async function remoteInputValue(remotePage: any, selector: string): Promise<string> {
  return remotePage.evaluate((targetSelector: string) => {
    const element = document.querySelector(targetSelector) as HTMLInputElement | HTMLTextAreaElement;
    return element.value;
  }, selector);
}

/**
 * 每条用例留一张视口截图：
 * - testInfo.outputPath（playwright 的 test-results，每次运行会清空）
 * - <仓库>/viewer-e2e-shots/<项目名>/（不清空，方便整批拷回来看）
 */
export async function snapshot(page: Page, testInfo: TestInfo, name: string): Promise<string> {
  const fileName = `${name}.png`;
  const path = testInfo.outputPath(fileName);
  await page.screenshot({ path, fullPage: false });
  const keepDirectory = join(process.cwd(), 'viewer-e2e-shots', testInfo.project.name);
  await mkdir(keepDirectory, { recursive: true });
  const testLabel = testInfo.titlePath
    .slice(1)
    .join('__')
    .replace(/[^a-zA-Z0-9.-]+/g, '_')
    .slice(-70);
  const kept = join(keepDirectory, `${testLabel}-retry${testInfo.retry}-${fileName}`);
  await page.screenshot({ path: kept, fullPage: false });
  await testInfo.attach(name, { path, contentType: 'image/png' });
  return kept;
}

/**
 * 用例里当前环境不执行的步骤（只适用于另一种环境 / 测试机太忙 / 已知问题），用例本身仍然算通过：
 * 把原因写进用例注记和输出，读结果时要搜「跳过一步」确认哪些断言没有真的执行
 */
export function skipStepFor(testInfo: TestInfo, reason: string): void {
  const description = `跳过一步：${reason}`;
  console.info(`[${testInfo.project.name}] ${description}`);
  testInfo.annotations.push({ type: 'skipped-step', description });
}

/**
 * 机器端（代理 + 静态服务器）每个 worker 进程只起一次。
 * Playwright 的 worker 崩溃后重启会换一个新进程，旧进程退出时代理一起没了，不需要额外清理。
 */
let machineSingleton: Promise<RealMachine> | null = null;

function startMachine(): Promise<RealMachine> {
  return (async () => {
    process.env.CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    process.env.MAX_SESSIONS = '10';

    const { ProxyService } = await import('../../../src/machine/proxy.service.js');
    const { loadConfig } = await import('../../../src/machine/config.js');

    const { server, baseUrl } = await startStaticServer();
    const proxy = new ProxyService({ ...loadConfig(), proxyPort: 0 }) as unknown as ProxyServiceLike;
    proxy.start();
    const proxyServer = (proxy as unknown as { server: http.Server }).server;
    await expect.poll(() => proxyServer.listening).toBe(true);
    const address = proxyServer.address();
    if (!address || typeof address === 'string') throw new Error('Machine proxy did not expose a port');
    server.unref();
    return { baseUrl, proxyPort: address.port };
  })();
}

export const test = base.extend<Fixtures>({
  machine: [
    // Playwright 要求 fixture 的第一个参数必须是解构形式；这里用不到任何依赖，取一个一定存在的
    async ({ browserName }, use) => {
      if (!browserName) throw new Error('Playwright fixtures are not available');
      if (!machineSingleton) machineSingleton = startMachine();
      await use(await machineSingleton);
    },
    { timeout: 120_000 },
  ],

  remote: [
    async ({ machine }, use) => {
      const { browserService } = await import('../../../src/machine/browser.service.js');
      const sessionId = randomUUID();
      await browserService.launchBrowser(sessionId, {
        viewport: { width: 1280, height: 800 },
        fingerprintOptions: { enabled: false },
        userDataDir: join(tmpdir(), `chrome-viewer-real-${sessionId}`),
      });
      const browser = browserService.getSessionBrowser(sessionId);
      if (!browser) throw new Error('Remote browser did not start');
      const page = (await browser.pages())[0];
      await page.setViewport({ width: 1280, height: 800 });
      await page.goto(`${machine.baseUrl}/tests/e2e/fixtures/chrome-interaction-target.html`, {
        waitUntil: 'domcontentloaded',
      });
      await use({
        sessionId,
        baseUrl: machine.baseUrl,
        proxyPort: machine.proxyPort,
        page,
        pages: () => browser.pages(),
      });
      await browserService.closeBrowser(sessionId);
    },
    { timeout: 120_000 },
  ],

  viewer: [
    async ({ context, remote }, use) => {
      const page = await prepareViewerPage(context, remote);
      const traffic = trackViewerPage(page);
      await page.goto(viewerUrlFor(remote, '/public/chrome-viewer/index.html'));
      await expect(page.locator('#streamStatus')).toHaveText('Stream: 已连接');
      await expect(page.locator('#eventsStatus')).toHaveText('Events: 已连接');
      await expect(page.locator('#screen')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('#frameStatus')).toContainText('1280×800');
      const input = await ViewerInput.create(page);
      const mapPoint = makeScreenMapper(page, '#screen');
      await use({
        page,
        input,
        remote,
        traffic,
        viewerUrl: page.url(),
        inputMode: input.mode,
        screenPoint: mapPoint,
        remoteCenter: (selector: string) => remoteCenterOf(remote.page, selector),
      });
      await page.close();
    },
    { timeout: 120_000 },
  ],
});

export { expect };

type RecordedViewer = { page: Page; traffic: string[] };

/** 打开别的 viewer 页面（比如旧版 H5 viewer）时调用：记录通道收发，并在失败诊断里用上 */
export function trackViewerPage(page: Page): string[] {
  const traffic = recordWebSocketTraffic(page);
  latestViewer = { page, traffic };
  return traffic;
}

/** 当前 worker 里最后打开的 viewer 页面，失败诊断用（一个 worker 同一时刻只跑一条用例） */
let latestViewer: RecordedViewer | null = null;

/** 记录一个页面上所有 WebSocket 的文本帧收发（二进制画面帧只记长度） */
export function recordWebSocketTraffic(page: Page): string[] {
  const traffic: string[] = [];
  page.on('websocket', (socket) => {
    const label = socket.url().includes('/events') ? 'events' : socket.url().includes('/stream') ? 'stream' : 'ws';
    const trim = (payload: string | Buffer) =>
      typeof payload === 'string' ? payload.slice(0, 240) : `<binary ${payload.length}B>`;
    socket.on('framesent', (frame) => traffic.push(`> ${label} ${frame.payload ? trim(frame.payload) : ''}`));
    socket.on('framereceived', (frame) => {
      if (typeof frame.payload === 'string') traffic.push(`< ${label} ${trim(frame.payload)}`);
    });
    socket.on('close', () => traffic.push(`x ${label} closed`));
  });
  return traffic;
}

/**
 * 在 describe 里调用一次：用例失败时打印 viewer 控制通道上最后一段收发和状态栏，
 * 方便区分"viewer 没发出去"和"机器端没处理"。
 */
export function diagnoseViewerOnFailure(): void {
  test.afterEach(async ({ browserName }, testInfo) => {
    if (!browserName) throw new Error('Playwright fixtures are not available');
    if (testInfo.status === testInfo.expectedStatus || !latestViewer) return;
    const { traffic, page } = latestViewer;
    const lines = traffic.filter((line) => !line.includes('"fps"'));
    console.info(`viewer traffic (last ${Math.min(lines.length, 60)} text frames of ${lines.length}):`);
    lines.slice(-60).forEach((line) => console.info(`  ${line}`));
    console.info('viewer status:', await viewerStatusText(page));
  });
}

/** 新开一个 viewer 页面（授权剪贴板、记录请求失败），还没导航 */
export async function prepareViewerPage(context: BrowserContext, remote: RealRemote): Promise<Page> {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: remote.baseUrl });
  const page = await context.newPage();
  page.on('requestfailed', (request) => {
    if (!request.url().startsWith('blob:')) {
      console.log('viewer request failed', request.url(), request.failure()?.errorText);
    }
  });
  return page;
}

/** 连到真实机器端的 viewer 地址 */
export function viewerUrlFor(remote: RealRemote, viewerPath: string): string {
  return `${remote.baseUrl}${viewerPath}?sessionId=${encodeURIComponent(remote.sessionId)}&token=integration&wsHost=127.0.0.1:${remote.proxyPort}&autoConnect=1`;
}

async function viewerStatusText(page: Page): Promise<string> {
  const parts: string[] = [];
  for (const id of ['#streamStatus', '#eventsStatus', '#alertStatus', '#frameStatus']) {
    try {
      parts.push(`${id}=${(await page.locator(id).textContent({ timeout: 1_000 })) ?? ''}`);
    } catch {
      parts.push(`${id}=<unavailable>`);
    }
  }
  return parts.join(' | ');
}

/** 这条用例所在的项目是不是触摸项目（按项目配置判断，用来整条跳过只属于一种环境的用例） */
export function projectHasTouch(testInfo: TestInfo): boolean {
  return testInfo.project.use.hasTouch === true;
}

export function fixtureUrl(remote: RealRemote, path: string): string {
  return `${remote.baseUrl}${path}`;
}

export { sleep };
