/**
 * 远程启动路径 PR-1b（提速 / UA 对齐 / 关闭日志 / 断线原因）单元测试。
 * puppeteer.connect 全程 mock，不起真浏览器、不碰网：
 * - 并行化：第二波一次并行发起（页面设置 / 预注入 / 指纹 / 焦点 / 鼠标 / 合并脚本，串行实现会在
 *   R2-P1 上红）；会话注册提前到第二波之前，启动截图与第二波并行（旧实现截图在第二波后才发起，
 *   R2-P4 会死锁红）；各步骤调用次数与入参不变
 * - UA 版本对齐：只作用于「指纹生成器生成的 UA」——browser.version() 的 Chrome 主版本（如 152）写回
 *   UA / appVersion / userAgentData 品牌与请求头，GREASE 品牌（Not(A:Brand）不动；调用方显式传的
 *   userAgent 原样生效、不改写（与本地路径 --user-agent= 一致）；拿不到版本时保持指纹原值
 * - 注册之前任何一步失败（如 pages() 断连）→ 兜底 provider.closeSession + 释放本地连接 + 原样上抛
 *   （带 keepAlive 的适配器不会跟着停，没人关会一直计费）
 * - 远程分支不再做文件选择器观察（本机文件上传在云端会话入口就被 remote-file-guard 拒绝）；
 *   剪贴板 / 文件点击拦截 / 反检测合并成一次 evaluateOnNewDocument + 一次 evaluate，注册顺序不变
 * - 断线：关闭流程中的 disconnected 只打 INFO（原来是误导的 WARN）；启动途中断开单独 WARN；
 *   非关闭断开打 WARN 并以 remote_disconnected 上报（沿 sessionClosed 事件 → gRPC session_status.reason）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockConfig = vi.hoisted(() => ({
  CONFIG: {
    maxSessions: 10,
    sessionTimeout: 0,
    disconnectionTimeout: 10000,
    activityReportInterval: 3000,
    sessionActivityTimeout: 10000,
    sessionIdleReclaimMinMs: 300000,
    remoteKeepalivePingMs: 60000,
    chromePath: '/fake/chrome',
    dataDir: '/tmp/pus-remote-launch-parallel-test/data',
    tempDir: '/tmp/pus-remote-launch-parallel-test/data/temp',
  },
}));
vi.mock('../../../../machine/config.js', () => ({
  CONFIG: mockConfig.CONFIG,
  machineEnv: {},
  default: mockConfig.CONFIG,
}));

const mockLaunch = vi.hoisted(() => vi.fn());
const mockConnect = vi.hoisted(() => vi.fn());
// 外部 CJS 依赖：源码按 `import x from 'mod'` 后再取 `x.default`，mock 需要多包一层 default
vi.mock('puppeteer-extra', () => ({
  default: { default: { launch: mockLaunch, connect: mockConnect }, launch: mockLaunch, connect: mockConnect },
}));

vi.mock('proxy-chain', () => ({
  default: {
    default: { anonymizeProxy: vi.fn(async (p: string) => p) },
    anonymizeProxy: vi.fn(async (p: string) => p),
  },
}));

/** generateFingerprint 的返回值按用例注入 */
const fingerprintHolder = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('../../../../machine/browser-utils.js', () => ({
  calculateUserDataDir: vi.fn(() => '/tmp/pus-remote-launch-parallel-test/user-data'),
  ensureUserDataDir: vi.fn(),
  getUserDataRoot: vi.fn(() => '/tmp/pus-remote-launch-parallel-test/user-data'),
  cleanLockFiles: vi.fn(),
  generateFingerprint: vi.fn(() => fingerprintHolder.value),
  getFingerprintInjectableScript: vi.fn(() => ''),
  applyFingerprintToPage: vi.fn(async () => {}),
}));

const mockAttachPageInitHandlers = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../../../machine/browser-target-handlers.js', () => ({
  handleTargetChangeHandler: vi.fn(() => vi.fn()),
  createDisconnectHandler: vi.fn(() => vi.fn()),
  createTargetHandler: vi.fn(() => vi.fn()),
  attachPageInitHandlers: mockAttachPageInitHandlers,
}));

vi.mock('../../../../machine/session_handlers/puppeteer-config.js', () => ({
  convertPuppeteerOptions: vi.fn(async () => ({})),
}));

vi.mock('../../../../machine/session_handlers/page-inject.js', () => ({
  injectFocusinScript: vi.fn(async () => {}),
  injectMouseTrackingScript: vi.fn(async () => {}),
  exposeFocusBridge: vi.fn(),
}));

vi.mock('../../../../machine/session_handlers/events-dialog.js', () => ({
  observeRemoteDialog: vi.fn(),
}));

vi.mock('../../../../machine/session_handlers/events-form.js', () => ({
  observeRemoteFileChooser: vi.fn(async () => {}),
}));

vi.mock('../../../../machine/session_handlers/events-downloads.js', () => ({
  setupSessionDownloads: vi.fn(async () => {}),
  removeSessionDownloads: vi.fn(),
}));

vi.mock('../../../../machine/browser-pid-registry.js', () => ({
  recordBrowserPid: vi.fn(() => true),
  removeBrowserPid: vi.fn(),
  cleanupOrphanBrowsers: vi.fn(async () => {}),
}));

vi.mock('../../../../machine/services/file.service.js', () => ({
  fileService: { cleanupSessionFiles: vi.fn(async () => {}) },
}));

/** closeRemoteSessionResources 靠它找 provider：测试里指向 fakeRuntime.providers */
const mockGetRuntime = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../../../../machine/remote-browser/config.js', () => ({
  getRemoteBrowserRuntime: (...args: unknown[]) => mockGetRuntime.fn(...(args as [])),
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import { launchBrowser } from '../../../../machine/browser-lifecycle.js';
import type { LifecycleState } from '../../../../machine/browser-lifecycle.js';
import type { RemoteBrowserRuntime } from '../../../../machine/remote-browser/config.js';
import type { RemoteBrowserProvider } from '../../../../machine/remote-browser/provider.js';
import { StaticWsRemoteBrowserProvider } from '../../../../machine/remote-browser/providers/static-ws.js';
import { stopAllRemoteKeepalives } from '../../../../machine/remote-browser/keepalive.js';
import { applyFingerprintToPage } from '../../../../machine/browser-utils.js';
import { observeRemoteFileChooser } from '../../../../machine/session_handlers/events-form.js';
import { injectFocusinScript, injectMouseTrackingScript } from '../../../../machine/session_handlers/page-inject.js';
import {
  alignFingerprintWithRemoteBrowser,
  extractChromeMajor,
} from '../../../../machine/remote-browser/remote-launch.js';
import { CLIPBOARD_INTERCEPTOR_SCRIPT } from '../../../../machine/session_handlers/clipboard-constants.js';
import { ANTI_DETECTION_SCRIPT } from '../../../../machine/browser-script-constants.js';

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const UPSTREAM_WS = 'ws://127.0.0.1:9222/devtools/browser/mock-1';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeChrome142Fingerprint(): Record<string, unknown> {
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
  return {
    fingerprint: {
      navigator: {
        userAgent: ua,
        appVersion:
          '5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
        userAgentData: {
          brands: [
            { brand: 'Not(A:Brand', version: '99' },
            { brand: 'Chromium', version: '142' },
            { brand: 'Google Chrome', version: '142' },
          ],
          mobile: false,
          platform: 'Windows',
          architecture: 'x86',
          bitness: '64',
          fullVersionList: [
            { brand: 'Not(A:Brand', version: '99.0.0.0' },
            { brand: 'Chromium', version: '142.0.7444.0' },
            { brand: 'Google Chrome', version: '142.0.7444.0' },
          ],
          model: '',
          platformVersion: '10.0.0',
          uaFullVersion: '142.0.7444.0',
        },
      },
    },
    headers: { 'User-Agent': ua },
  };
}

function makePage(): Record<string, ReturnType<typeof vi.fn>> {
  return {
    setViewport: vi.fn(async () => {}),
    emulateTimezone: vi.fn(async () => {}),
    setUserAgent: vi.fn(async () => {}),
    setCookie: vi.fn(async () => {}),
    goto: vi.fn(async () => {}),
    evaluate: vi.fn(async () => {}),
    evaluateOnNewDocument: vi.fn(async () => {}),
    on: vi.fn(),
    isClosed: vi.fn(() => false),
    url: vi.fn(() => 'about:blank'),
    target: vi.fn(() => ({ _targetId: 'target-1' })),
  };
}

/** browser.version 可按用例覆盖；不设时和旧 mock 一样没有 version 方法（拿不到版本 → 跳过对齐） */
function makeRemoteBrowser(
  page: ReturnType<typeof makePage>,
  version?: string
): Record<string, ReturnType<typeof vi.fn>> {
  const browser = {
    pages: vi.fn(async () => [page]),
    on: vi.fn(),
    close: vi.fn(async () => {}),
    process: vi.fn(() => null),
    isConnected: vi.fn(() => true),
    wsEndpoint: vi.fn(() => UPSTREAM_WS),
    target: vi.fn(() => ({
      createCDPSession: vi.fn(async () => ({ send: vi.fn(async () => ({})), detach: vi.fn(async () => {}) })),
    })),
  };
  if (version !== undefined) {
    browser.version = vi.fn(async () => version);
  }
  return browser;
}

function makeState(): LifecycleState {
  return {
    sessions: new Map(),
    connections: new Map(),
    disconnectionTimers: new Map(),
    connectTimers: new Map(),
    userSharedBrowsers: new Map(),
    closingSessions: new Map(),
    emit: vi.fn(),
    takeScreenshot: vi.fn(async () => '/screenshots/x.jpeg'),
    closeBrowser: vi.fn(async () => true),
  } as unknown as LifecycleState;
}

function makeRuntime(provider: RemoteBrowserProvider): RemoteBrowserRuntime {
  return {
    providers: [provider],
    selectProvider: () => provider,
    findProvider: (name: string) => (provider.name === name ? provider : undefined),
    summary: () => `${provider.name}(fake)`,
  };
}

let state: LifecycleState;
let staticProvider: StaticWsRemoteBrowserProvider;
let runtime: RemoteBrowserRuntime;

beforeEach(() => {
  vi.clearAllMocks();
  fingerprintHolder.value = null;
  stopAllRemoteKeepalives();
  state = makeState();
  staticProvider = new StaticWsRemoteBrowserProvider({ name: 'manual', wsEndpoint: UPSTREAM_WS, maxConcurrent: 1 });
  runtime = makeRuntime(staticProvider);
  mockGetRuntime.fn.mockReturnValue(runtime);
  mockAttachPageInitHandlers.mockImplementation(async () => {});
  vi.mocked(applyFingerprintToPage).mockImplementation(async () => {});
  vi.mocked(injectFocusinScript).mockImplementation(async () => {});
});

afterEach(() => {
  stopAllRemoteKeepalives();
  vi.useRealTimers();
});

/** 拿 launchRemoteBrowser 挂到 browser.on('disconnected') 的处理器 */
function getDisconnectedHandler(browser: Record<string, ReturnType<typeof vi.fn>>): () => void {
  const call = browser.on.mock.calls.find(([event]) => event === 'disconnected');
  if (!call) throw new Error('disconnected 处理器没有注册');
  return call[1] as () => void;
}

describe('并行化（分波与注册时序）', () => {
  it('R2-P1: 第二波一次并行发起（页面设置/预注入/指纹/焦点同波）；预注入带 remoteSession 标记', async () => {
    const page = makePage();
    fingerprintHolder.value = makeChrome142Fingerprint();
    const uaInvoked = createDeferred<void>();
    let uaEnd = 0;
    let fpStart = 0;
    let focusStart = 0;
    let attachStart = 0;
    page.setUserAgent = vi.fn(async () => {
      uaInvoked.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
      uaEnd = Date.now();
    });
    // 指纹注入与焦点/鼠标/合并脚本必须和页面设置同一波并行发起：
    // 旧实现里指纹/焦点排在第二波之后（setUserAgent 完成后才开始），这些断言会红
    vi.mocked(applyFingerprintToPage).mockImplementation(async () => {
      fpStart = Date.now();
    });
    vi.mocked(injectFocusinScript).mockImplementation(async () => {
      focusStart = Date.now();
    });
    // 预注入等 setUserAgent 被调用过才完成：串行实现会死锁
    mockAttachPageInitHandlers.mockImplementation(async () => {
      attachStart = Date.now();
      await uaInvoked.promise;
    });
    const browser = makeRemoteBrowser(page, 'Chrome/152.0.6792.0');
    mockConnect.mockResolvedValue(browser);

    const instance = await launchBrowser(state, SESSION_ID, {
      userId: 7,
      userAgent: 'TestUA/1.0',
      viewport: { width: 800, height: 600 },
    });

    // 三件事都要在 setUserAgent 完成之前「开始」＝与它同波并行
    expect(fpStart).toBeGreaterThan(0);
    expect(focusStart).toBeGreaterThan(0);
    expect(attachStart).toBeGreaterThan(0);
    expect(fpStart).toBeLessThan(uaEnd);
    expect(focusStart).toBeLessThan(uaEnd);
    expect(attachStart).toBeLessThan(uaEnd);
    expect(page.setUserAgent).toHaveBeenCalledTimes(1);
    expect(page.setUserAgent).toHaveBeenCalledWith('TestUA/1.0');
    expect(page.setViewport).toHaveBeenCalledTimes(1);
    expect(page.setViewport).toHaveBeenCalledWith({ width: 800, height: 600 });
    expect(mockAttachPageInitHandlers).toHaveBeenCalledTimes(1);
    expect(mockAttachPageInitHandlers.mock.calls[0][3]).toMatchObject({
      timezone: undefined,
      remoteSession: true,
    });
    expect(applyFingerprintToPage).toHaveBeenCalledTimes(1);
    expect(applyFingerprintToPage.mock.calls[0][1]).toBeDefined();
    expect(typeof instance.remote?.createRequestedAt).toBe('number');
  });

  it('R2-P2: 剪贴板/文件拦截/反检测合并成一次 evaluateOnNewDocument + 一次 evaluate，注册顺序不变', async () => {
    const page = makePage();
    mockConnect.mockResolvedValue(makeRemoteBrowser(page, 'Chrome/152.0.6792.0'));

    await launchBrowser(state, SESSION_ID, { userId: 7 });

    // injectFocusinScript / injectMouseTrackingScript 是 mock：真正的 eOND 只有合并的那一次
    expect(page.evaluateOnNewDocument).toHaveBeenCalledTimes(1);
    const newDocSource = page.evaluateOnNewDocument.mock.calls[0][0] as string;
    expect(newDocSource).toContain(CLIPBOARD_INTERCEPTOR_SCRIPT);
    expect(newDocSource).toContain('preventDefault'); // 文件点击拦截
    expect(newDocSource).toContain(ANTI_DETECTION_SCRIPT);
    expect(newDocSource.indexOf(CLIPBOARD_INTERCEPTOR_SCRIPT)).toBeLessThan(newDocSource.indexOf('preventDefault'));
    expect(newDocSource.indexOf('preventDefault')).toBeLessThan(newDocSource.indexOf(ANTI_DETECTION_SCRIPT));

    // 当前文档一次补齐剪贴板 + 反检测；文件点击拦截只对新文档注册
    expect(page.evaluate).toHaveBeenCalledTimes(1);
    const curDocSource = page.evaluate.mock.calls[0][0] as string;
    expect(curDocSource).toContain(CLIPBOARD_INTERCEPTOR_SCRIPT);
    expect(curDocSource).toContain(ANTI_DETECTION_SCRIPT);
    expect(curDocSource).not.toContain('preventDefault');

    // 焦点 / 鼠标脚本照旧各调一次，入参不变
    expect(injectFocusinScript).toHaveBeenCalledTimes(1);
    expect(injectFocusinScript.mock.calls[0][0]).toBe(SESSION_ID);
    expect(injectMouseTrackingScript).toHaveBeenCalledTimes(1);
    expect(injectMouseTrackingScript.mock.calls[0][1]).toBe(false);
  });

  it('R2-P3: 远程分支不再做文件选择器观察（本机文件上传在云端会话被守卫拒绝）', async () => {
    const page = makePage();
    mockConnect.mockResolvedValue(makeRemoteBrowser(page));

    await launchBrowser(state, SESSION_ID, { userId: 7 });

    expect(observeRemoteFileChooser).not.toHaveBeenCalled();
  });

  it('R2-P4: 会话注册提前到第二波之前，启动截图与第二波并行发起（旧实现截图在第二波后才发起，会死锁红）', async () => {
    const page = makePage();
    const screenshotInvoked = createDeferred<void>();
    let screenshotInvokedAt = 0;
    let viewportStart = 0;
    state.takeScreenshot = vi.fn(async () => {
      screenshotInvokedAt = Date.now();
      screenshotInvoked.resolve();
      await new Promise((resolve) => setTimeout(resolve, 10));
      return '/screenshots/gated.jpeg';
    });
    // 视口（第二波）等截图被发起过才完成：旧实现里注册（截图发起）排在第二波完成之后，这里会死锁
    page.setViewport = vi.fn(async () => {
      viewportStart = Date.now();
      await screenshotInvoked.promise;
    });
    mockConnect.mockResolvedValue(makeRemoteBrowser(page));

    const instance = await launchBrowser(state, SESSION_ID, {
      userId: 7,
      viewport: { width: 800, height: 600 },
    });

    expect(instance.screenshotUrl).toBe('/screenshots/gated.jpeg');
    expect(state.takeScreenshot).toHaveBeenCalledTimes(1);
    expect(page.setViewport).toHaveBeenCalledTimes(1);
    expect(screenshotInvokedAt).toBeGreaterThan(0);
    expect(viewportStart).toBeGreaterThan(0);
    // 截图在注册后立刻发起，早于第二波任务（视口）开始——才能藏进指纹注入的时间窗
    expect(screenshotInvokedAt).toBeLessThanOrEqual(viewportStart);
    expect(state.sessions.get(SESSION_ID)?.remote).toBeDefined();
  });
});

describe('UA 版本对齐', () => {
  it('R2-P5: 指纹 UA 的 Chrome 主版本对齐到 browser.version()；GREASE 品牌不动', async () => {
    const page = makePage();
    const fingerprint = makeChrome142Fingerprint();
    fingerprintHolder.value = fingerprint;
    mockConnect.mockResolvedValue(makeRemoteBrowser(page, 'Chrome/152.0.6792.0'));

    await launchBrowser(state, SESSION_ID, { userId: 7 });

    const nav = (fingerprint.fingerprint as Record<string, unknown>).navigator as Record<string, unknown>;
    expect(nav.userAgent).toContain('Chrome/152.0.0.0');
    expect(nav.userAgent).not.toContain('Chrome/142');
    expect(nav.appVersion).toContain('Chrome/152.0.0.0');
    const uaData = nav.userAgentData as Record<string, unknown>;
    expect(uaData.brands).toEqual([
      { brand: 'Not(A:Brand', version: '99' },
      { brand: 'Chromium', version: '152' },
      { brand: 'Google Chrome', version: '152' },
    ]);
    expect(uaData.fullVersionList).toEqual([
      { brand: 'Not(A:Brand', version: '99.0.0.0' },
      { brand: 'Chromium', version: '152.0.7444.0' },
      { brand: 'Google Chrome', version: '152.0.7444.0' },
    ]);
    expect(uaData.uaFullVersion).toBe('152.0.7444.0');
    expect(fingerprint.headers).toEqual({
      'User-Agent': expect.stringContaining('Chrome/152.0.0.0'),
    });

    // 页面级 UA 与指纹注入用的都是对齐后的值、同一个指纹对象
    expect(page.setUserAgent).toHaveBeenCalledWith(expect.stringContaining('Chrome/152.0.0.0'));
    expect(applyFingerprintToPage).toHaveBeenCalledTimes(1);
    expect(applyFingerprintToPage.mock.calls[0][1]).toBe(fingerprint);
  });

  it('R2-P6: 调用方显式传的 userAgent 原样生效，UA/appVersion/brands/请求头都不改写（与本地路径一致）', async () => {
    const page = makePage();
    const fingerprint = makeChrome142Fingerprint();
    fingerprintHolder.value = fingerprint;
    mockConnect.mockResolvedValue(makeRemoteBrowser(page, 'HeadlessChrome/153.0.1.2'));

    const explicitUa = 'TestUA Chrome/142.0.0.0 Safari/537.36';
    await launchBrowser(state, SESSION_ID, { userId: 7, userAgent: explicitUa });

    // 显式 UA 原样生效：哪怕和远端真实主版本（153）对不上也不改——这是调用方的选择
    expect(page.setUserAgent).toHaveBeenCalledWith(explicitUa);
    // 指纹侧同步显式 UA（原有行为），其余指纹特征保持原值、不被对齐
    const nav = (fingerprint.fingerprint as Record<string, unknown>).navigator as Record<string, unknown>;
    expect(nav.userAgent).toBe(explicitUa);
    expect(nav.appVersion).toContain('Chrome/142.0.0.0');
    const uaData = nav.userAgentData as Record<string, unknown>;
    expect(uaData.brands).toEqual([
      { brand: 'Not(A:Brand', version: '99' },
      { brand: 'Chromium', version: '142' },
      { brand: 'Google Chrome', version: '142' },
    ]);
    expect(fingerprint.headers).toEqual({ 'User-Agent': explicitUa });
  });

  it('R2-P7: 拿不到远端版本（无 version 方法）→ 指纹 UA 保持原值，启动照常', async () => {
    const page = makePage();
    fingerprintHolder.value = makeChrome142Fingerprint();
    mockConnect.mockResolvedValue(makeRemoteBrowser(page)); // 没有 version 方法

    const instance = await launchBrowser(state, SESSION_ID, { userId: 7 });

    expect(page.setUserAgent).toHaveBeenCalledWith(expect.stringContaining('Chrome/142.0.0.0'));
    expect(instance.remote).toBeDefined();
  });

  it('R2-P8: extractChromeMajor 解析 product 串（含 HeadlessChrome）', () => {
    expect(extractChromeMajor('Chrome/152.0.6792.0')).toBe('152');
    expect(extractChromeMajor('HeadlessChrome/153.0.1.2')).toBe('153');
    expect(extractChromeMajor('Firefox/121.0')).toBeUndefined();
  });

  it('R2-P9: alignFingerprintWithRemoteBrowser 对非 Chrome 指纹（Firefox UA）不动、返回 false', () => {
    const fingerprint = {
      fingerprint: {
        navigator: {
          userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0',
        },
      },
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0' },
    };
    const aligned = alignFingerprintWithRemoteBrowser(
      fingerprint as unknown as Parameters<typeof alignFingerprintWithRemoteBrowser>[0],
      'Chrome/152.0.6792.0',
      SESSION_ID
    );
    expect(aligned).toBe(false);
    expect(fingerprint.fingerprint.navigator.userAgent).toContain('Firefox/121.0');
  });
});

describe('断线原因（remote_disconnected）与关闭日志', () => {
  it('R2-P10: 关闭流程中的 disconnected 只打 INFO，不再误打 WARN，也不重复关会话', async () => {
    const page = makePage();
    const browser = makeRemoteBrowser(page);
    mockConnect.mockResolvedValue(browser);
    await launchBrowser(state, SESSION_ID, { userId: 7 });
    mockLogger.warn.mockClear();
    mockLogger.info.mockClear();

    // 模拟收到关闭请求：closeBrowser 在途（closingSessions 有记录）
    state.closingSessions.set(SESSION_ID, Promise.resolve(true));
    getDisconnectedHandler(browser)();

    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.stringContaining(`远程浏览器已关闭 (sessionId: ${SESSION_ID})`)
    );
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(state.closeBrowser).not.toHaveBeenCalled();
  });

  it('R2-P11: 非关闭断开（厂商回收 / 网络断）打 WARN 并以 remote_disconnected 关闭会话', async () => {
    const page = makePage();
    const browser = makeRemoteBrowser(page);
    mockConnect.mockResolvedValue(browser);
    await launchBrowser(state, SESSION_ID, { userId: 7 });
    mockLogger.warn.mockClear();

    getDisconnectedHandler(browser)();

    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn.mock.calls[0][0]).toContain('CDP 连接已断开');
    expect(state.closeBrowser).toHaveBeenCalledWith(SESSION_ID, 'remote_disconnected');
  });

  it('R2-P12: 会话已被清理后的迟到的 disconnected 不打 WARN、不重复关闭', async () => {
    const page = makePage();
    const browser = makeRemoteBrowser(page);
    mockConnect.mockResolvedValue(browser);
    await launchBrowser(state, SESSION_ID, { userId: 7 });
    state.sessions.delete(SESSION_ID);
    mockLogger.warn.mockClear();

    getDisconnectedHandler(browser)();

    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(state.closeBrowser).not.toHaveBeenCalled();
  });

  it('R2-P13: 保活 ping 失败按断线处理，closeBrowser 带 remote_disconnected', async () => {
    vi.useFakeTimers();
    const page = makePage();
    const browser = makeRemoteBrowser(page);
    // 保活的 CDP ping 直接失败，模拟连接已断
    browser.target = vi.fn(() => ({
      createCDPSession: vi.fn(async () => ({
        send: vi.fn(async () => {
          throw new Error('connection gone');
        }),
        detach: vi.fn(async () => {}),
      })),
    }));
    mockConnect.mockResolvedValue(browser);

    await launchBrowser(state, SESSION_ID, { userId: 7 });
    await vi.advanceTimersByTimeAsync(61_000);

    expect(state.closeBrowser).toHaveBeenCalledWith(SESSION_ID, 'remote_disconnected');
  });

  it('R2-P15: 启动途中（会话还没注册）断开 → 单独 WARN「启动途中断开」，不调 closeBrowser', async () => {
    const page = makePage();
    const browser = makeRemoteBrowser(page);
    const pagesGate = createDeferred<ReturnType<typeof makePage>>();
    browser.pages = vi.fn(() => pagesGate.promise);
    mockConnect.mockResolvedValue(browser);
    mockLogger.warn.mockClear();
    mockLogger.info.mockClear();

    const launchPromise = launchBrowser(state, SESSION_ID, { userId: 7 });
    // 等 disconnected 处理器挂上（connect 之后、pages() 返回之前），再模拟连接断开
    for (let i = 0; i < 100; i++) {
      if (browser.on.mock.calls.some(([event]) => event === 'disconnected')) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(browser.on.mock.calls.some(([event]) => event === 'disconnected')).toBe(true);
    getDisconnectedHandler(browser)();

    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn.mock.calls[0][0]).toContain('启动途中断开');
    expect(state.closeBrowser).not.toHaveBeenCalled();
    expect(state.sessions.has(SESSION_ID)).toBe(false);

    // 随后初始化步骤失败：启动失败 + 兜底关远端（与 R2-P14 同一条路径）
    pagesGate.reject(new Error('cdp connection gone'));
    await expect(launchPromise).rejects.toThrow(/cdp connection gone/);
  });
});

describe('启动截图上限（截图挂住不挡会话就绪）', () => {
  it('R2-P16: takeScreenshot 永不返回 → 启动在上限内照常完成，screenshotUrl 为 undefined，其余步骤照常', async () => {
    vi.useFakeTimers();
    const page = makePage();
    // 模拟真实网关上见过的情况：Page.captureScreenshot 挂住 33 秒直到页面被关
    state.takeScreenshot = vi.fn(() => new Promise<string | undefined>(() => {}));
    mockConnect.mockResolvedValue(makeRemoteBrowser(page));

    const launchPromise = launchBrowser(state, SESSION_ID, { userId: 7 });
    // 让启动跑到挂住的那一步，再推进 5.1 秒：截图上限定时器到点，启动照常完成
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(5_100);
    const instance = await launchPromise;

    expect(instance.screenshotUrl).toBeUndefined();
    expect(instance.remote).toBeDefined();
    expect(state.sessions.get(SESSION_ID)?.remote).toBeDefined();
    // 其余步骤照常完成（焦点注入、合并脚本、会话注册都在）
    expect(injectFocusinScript).toHaveBeenCalledTimes(1);
    expect(page.evaluateOnNewDocument).toHaveBeenCalledTimes(1);
    expect(state.takeScreenshot).toHaveBeenCalledTimes(1);
  });
});

describe('注册之前失败的兜底（防 keepAlive 型适配器的孤儿计费会话）', () => {
  it('R2-P14: connect 成功后 pages() 失败 → closeSession 恰好一次、本地连接释放、错误原样上抛、会话不注册', async () => {
    const page = makePage();
    const browser = makeRemoteBrowser(page);
    browser.pages = vi.fn(async () => {
      throw new Error('cdp connection gone');
    });
    mockConnect.mockResolvedValue(browser);
    const closeSessionSpy = vi.spyOn(staticProvider, 'closeSession');

    await expect(launchBrowser(state, SESSION_ID, { userId: 7 })).rejects.toThrow(/cdp connection gone/);

    expect(closeSessionSpy).toHaveBeenCalledTimes(1);
    expect(closeSessionSpy).toHaveBeenCalledWith(SESSION_ID);
    expect(browser.close).toHaveBeenCalledTimes(1);
    expect(state.sessions.has(SESSION_ID)).toBe(false);
  });
});
