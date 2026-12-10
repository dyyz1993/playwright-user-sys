/**
 * 远程浏览器启动 / 关闭路径（PR-1）单元测试。
 * puppeteer.connect 全程 mock，不起真浏览器、不碰网：
 * - launchBrowser 的远程分支开关：未配置 = 走本地 launch；配了代理 / 共享登录态 = 显式拒绝
 * - 远程成功路径：connect 带上游 ws 与 Authorization 头；SessionInfo 带 remote、没有本机 port/path；pid 不登记
 * - 失败路径：createSession / connect 失败或超时 → provider.closeSession 兜底关闭（防孤儿计费）
 * - 关闭路径：先 provider.closeSession 再 browser.close()，一条失败不挡另一条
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
    dataDir: '/tmp/pus-remote-launch-test/data',
    tempDir: '/tmp/pus-remote-launch-test/data/temp',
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

vi.mock('../../../../machine/browser-utils.js', () => ({
  calculateUserDataDir: vi.fn(() => '/tmp/pus-remote-launch-test/user-data'),
  ensureUserDataDir: vi.fn(),
  getUserDataRoot: vi.fn(() => '/tmp/pus-remote-launch-test/user-data'),
  cleanLockFiles: vi.fn(),
  generateFingerprint: vi.fn(() => null),
  getFingerprintInjectableScript: vi.fn(() => ''),
  applyFingerprintToPage: vi.fn(async () => {}),
}));

vi.mock('../../../../machine/browser-target-handlers.js', () => ({
  handleTargetChangeHandler: vi.fn(() => vi.fn()),
  createDisconnectHandler: vi.fn(() => vi.fn()),
  createTargetHandler: vi.fn(() => vi.fn()),
  attachPageInitHandlers: vi.fn(async () => {}),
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

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { launchBrowser, closeBrowser } from '../../../../machine/browser-lifecycle.js';
import type { LifecycleState } from '../../../../machine/browser-lifecycle.js';
import type { RemoteBrowserRuntime } from '../../../../machine/remote-browser/config.js';
import type { RemoteBrowserProvider } from '../../../../machine/remote-browser/provider.js';
import { StaticWsRemoteBrowserProvider } from '../../../../machine/remote-browser/providers/static-ws.js';
import { CloudflareRemoteBrowserProvider } from '../../../../machine/remote-browser/providers/cloudflare.js';
import {
  startRemoteKeepalive,
  stopAllRemoteKeepalives,
  isRemoteKeepaliveActive,
} from '../../../../machine/remote-browser/keepalive.js';
import { recordBrowserPid } from '../../../../machine/browser-pid-registry.js';
import { setupSessionDownloads } from '../../../../machine/session_handlers/events-downloads.js';

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const UPSTREAM_WS = 'ws://127.0.0.1:9222/devtools/browser/mock-1';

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

function makeRemoteBrowser(page: ReturnType<typeof makePage>): Record<string, ReturnType<typeof vi.fn>> {
  return {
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
}

/** 本地路径用的 launch 出来的浏览器（含进程） */
function makeLocalBrowser(page: ReturnType<typeof makePage>): Record<string, ReturnType<typeof vi.fn>> {
  const browser = makeRemoteBrowser(page);
  browser.process = vi.fn(() => ({ pid: 4321 }) as unknown as NodeJS.Process);
  browser.wsEndpoint = vi.fn(() => 'ws://127.0.0.1:9333/devtools/browser/local-1');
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
  stopAllRemoteKeepalives();
  state = makeState();
  staticProvider = new StaticWsRemoteBrowserProvider({ name: 'manual', wsEndpoint: UPSTREAM_WS, maxConcurrent: 1 });
  runtime = makeRuntime(staticProvider);
  mockGetRuntime.fn.mockReturnValue(runtime);
});

afterEach(() => {
  stopAllRemoteKeepalives();
  vi.useRealTimers();
});

describe('launchBrowser 远程分支开关', () => {
  it('R-01: 未配置远程 provider（getRemoteBrowserRuntime 为 null）→ 走本地 launch，不 connect', async () => {
    mockGetRuntime.fn.mockReturnValue(null);
    const page = makePage();
    mockLaunch.mockResolvedValue(makeLocalBrowser(page));

    const instance = await launchBrowser(state, SESSION_ID, { userId: 7 });

    expect(mockLaunch).toHaveBeenCalledTimes(1);
    expect(mockConnect).not.toHaveBeenCalled();
    expect(recordBrowserPid).toHaveBeenCalledTimes(1); // 本地路径照旧登记 pid
    expect(instance.port).toBe(9333);
    expect(state.sessions.get(SESSION_ID)?.remote).toBeUndefined();
  });

  it('R-02: 远程开启 + 按会话代理 → 显式抛错，不起任何浏览器', async () => {
    await expect(launchBrowser(state, SESSION_ID, { proxy: 'http://127.0.0.1:8080' })).rejects.toThrow(
      /远程会话暂不支持按会话代理/
    );
    expect(mockLaunch).not.toHaveBeenCalled();
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('R-03: 远程开启 + 共享登录态 → 显式抛错', async () => {
    await expect(launchBrowser(state, SESSION_ID, { sharedUserData: true, userId: 7 })).rejects.toThrow(
      /共享登录态在远程会话不可用/
    );
    expect(mockLaunch).not.toHaveBeenCalled();
    expect(mockConnect).not.toHaveBeenCalled();
  });
});

describe('launchBrowser 远程成功路径', () => {
  it('R-04: connect 带上游 ws 与 Authorization 头；SessionInfo 带 remote、无本机 port/path；pid 不登记', async () => {
    const page = makePage();
    const browser = makeRemoteBrowser(page);
    mockConnect.mockResolvedValue(browser);

    const instance = await launchBrowser(state, SESSION_ID, {
      userId: 7,
      userAgent: 'TestUA/1.0',
      viewport: { width: 800, height: 600 },
    });

    // connect 的参数
    expect(mockConnect).toHaveBeenCalledTimes(1);
    const connectOptions = mockConnect.mock.calls[0][0];
    expect(connectOptions.browserWSEndpoint).toBe(UPSTREAM_WS);
    // static-ws 没有 connectionHeaders，headers 应为 undefined
    expect(connectOptions.headers).toBeUndefined();
    expect(connectOptions.protocolTimeout).toBe(60000);
    expect(connectOptions.defaultViewport).toEqual({ width: 800, height: 600, deviceScaleFactor: 1 });

    // 返回的实例：远程会话没有本机端口，远端信息随实例带出（gRPC SessionResponse 用）
    expect(instance).toEqual({
      browserWSEndpoint: UPSTREAM_WS,
      port: 0,
      path: '',
      screenshotUrl: '/screenshots/x.jpeg',
      remote: expect.objectContaining({
        provider: 'manual',
        providerSessionId: SESSION_ID,
        upstreamWs: UPSTREAM_WS,
      }),
    });
    expect(typeof instance.remote?.createRequestedAt).toBe('number');
    expect(instance.remote?.createRequestedAt).toBeLessThanOrEqual(instance.remote?.connectedAt ?? Infinity);

    // SessionInfo
    const session = state.sessions.get(SESSION_ID);
    expect(session).toBeDefined();
    expect(session!.port).toBeUndefined();
    expect(session!.path).toBeUndefined();
    expect(session!.remote).toMatchObject({
      provider: 'manual',
      providerSessionId: SESSION_ID, // static-ws 用机器端会话 id 占位
      upstreamWs: UPSTREAM_WS,
    });
    expect(typeof session!.remote!.connectedAt).toBe('number');
    // createRequestedAt 是发出创建请求前的墙钟，不晚于连接完成时刻（PR-2a 起随 SessionInfo / SessionResponse 带出）
    expect(typeof session!.remote!.createRequestedAt).toBe('number');
    expect(session!.remote!.createRequestedAt).toBeLessThanOrEqual(session!.remote!.connectedAt);

    // 远程路径不登记 pid、不做下载管理
    expect(recordBrowserPid).not.toHaveBeenCalled();
    expect(setupSessionDownloads).not.toHaveBeenCalled();

    // 页面级设置照常应用（UA / viewport 是页面级 CDP）
    expect(page.setUserAgent).toHaveBeenCalledWith('TestUA/1.0');
    expect(page.setViewport).toHaveBeenCalledWith({ width: 800, height: 600 });

    // 保活已启动
    expect(isRemoteKeepaliveActive(SESSION_ID)).toBe(true);
  });

  it('R-05: cloudflare provider 的 Authorization 头传给 connect', async () => {
    const nowMs = 1_700_000_000_000;
    const cfProvider = new CloudflareRemoteBrowserProvider({
      name: 'cf-main',
      accountId: 'acct-1',
      apiToken: 'SECRET-TOKEN',
      maxConcurrent: 2,
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        json: async () => ({ sessionId: 'cf-1', webSocketDebuggerUrl: 'wss://browser.dev/cf-1' }),
      })) as unknown as typeof fetch,
      now: () => nowMs,
    });
    runtime = makeRuntime(cfProvider);
    mockGetRuntime.fn.mockReturnValue(runtime);
    mockConnect.mockResolvedValue(makeRemoteBrowser(makePage()));

    const instance = await launchBrowser(state, SESSION_ID, {});

    expect(mockConnect.mock.calls[0][0].browserWSEndpoint).toBe('wss://browser.dev/cf-1');
    expect(mockConnect.mock.calls[0][0].headers).toEqual({ Authorization: 'Bearer SECRET-TOKEN' });
    expect(instance.port).toBe(0);
    expect(state.sessions.get(SESSION_ID)?.remote?.providerSessionId).toBe('cf-1');
  });
});

describe('launchBrowser 远程失败路径（兜底关远端，防孤儿计费）', () => {
  it('R-06: connect 失败 → provider.closeSession 被调，错误向上抛', async () => {
    mockConnect.mockRejectedValue(new Error('ws handshake failed'));
    const closeSessionSpy = vi.spyOn(staticProvider, 'closeSession');

    await expect(launchBrowser(state, SESSION_ID, {})).rejects.toThrow(/ws handshake failed/);
    expect(closeSessionSpy).toHaveBeenCalledWith(SESSION_ID);
    expect(state.sessions.has(SESSION_ID)).toBe(false);
  });

  it('R-07: createSession 失败 → 直接抛错（还没有远端会话可关，closeSession 不被调）', async () => {
    const failingProvider = new StaticWsRemoteBrowserProvider({
      name: 'manual',
      wsEndpoint: UPSTREAM_WS,
      maxConcurrent: 1,
    });
    vi.spyOn(failingProvider, 'createSession').mockRejectedValue(new Error('no capacity'));
    const closeSessionSpy = vi.spyOn(failingProvider, 'closeSession');
    runtime = makeRuntime(failingProvider);
    mockGetRuntime.fn.mockReturnValue(runtime);

    await expect(launchBrowser(state, SESSION_ID, {})).rejects.toThrow(/no capacity/);
    expect(closeSessionSpy).not.toHaveBeenCalled();
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('R-08: connect 挂起超过 120 秒 → 按超时失败并 closeSession 兜底', async () => {
    vi.useFakeTimers();
    mockConnect.mockReturnValue(new Promise(() => {}));
    const closeSessionSpy = vi.spyOn(staticProvider, 'closeSession');

    const promise = launchBrowser(state, SESSION_ID, {});
    // 先挂上处理器再推进 fake 时钟：否则超时拒绝落在 advanceTimersByTimeAsync 的
    // 微任务清扫里，会被当成 unhandled rejection 记一条全局错误
    void promise.catch(() => {});
    await vi.advanceTimersByTimeAsync(120_001);
    await expect(promise).rejects.toThrow(/远程浏览器连接超时/);
    expect(closeSessionSpy).toHaveBeenCalledWith(SESSION_ID);
  });
});

describe('closeBrowser 远程关闭路径', () => {
  function registerRemoteSession(browser: Record<string, ReturnType<typeof vi.fn>>): void {
    state.sessions.set(SESSION_ID, {
      browser: browser as unknown as import('puppeteer-core').Browser,
      lastActivity: Date.now(),
      startTime: Date.now(),
      wsEndpoint: UPSTREAM_WS,
      config: {},
      sessionId: SESSION_ID,
      remote: { provider: 'manual', providerSessionId: SESSION_ID, upstreamWs: UPSTREAM_WS, connectedAt: Date.now() },
    });
  }

  it('R-09: 先 provider.closeSession 再 browser.close()，会话关闭事件照常发', async () => {
    const browser = makeRemoteBrowser(makePage());
    registerRemoteSession(browser);
    const closeSessionSpy = vi.spyOn(staticProvider, 'closeSession');
    const callOrder: string[] = [];
    closeSessionSpy.mockImplementation(async () => {
      callOrder.push('closeSession');
    });
    browser.close.mockImplementation(async () => {
      callOrder.push('browser.close');
    });
    startRemoteKeepalive(SESSION_ID, browser as never, { intervalMs: 60_000, onDown: () => {} });

    const result = await closeBrowser(state, SESSION_ID);

    expect(result).toBe(true);
    expect(callOrder).toEqual(['closeSession', 'browser.close']);
    expect(browser.close).toHaveBeenCalledTimes(1);
    expect(state.sessions.has(SESSION_ID)).toBe(false);
    expect(isRemoteKeepaliveActive(SESSION_ID)).toBe(false); // 保活定时器已清
    expect(state.emit).toHaveBeenCalledWith('sessionClosed', SESSION_ID, expect.any(Number));
  });

  it('R-10: provider.closeSession 失败不挡 browser.close()，关闭仍算成功', async () => {
    const browser = makeRemoteBrowser(makePage());
    registerRemoteSession(browser);
    const closeSessionSpy = vi.spyOn(staticProvider, 'closeSession');
    closeSessionSpy.mockRejectedValue(new Error('remote delete failed'));

    const result = await closeBrowser(state, SESSION_ID);

    expect(result).toBe(true);
    expect(closeSessionSpy).toHaveBeenCalledTimes(1);
    expect(browser.close).toHaveBeenCalledTimes(1);
    expect(state.sessions.has(SESSION_ID)).toBe(false);
  });

  it('R-11: 本地会话关闭不走远程清理', async () => {
    const browser = makeLocalBrowser(makePage());
    state.sessions.set(SESSION_ID, {
      port: 9333,
      path: '/devtools/browser/local-1',
      browser: browser as unknown as import('puppeteer-core').Browser,
      lastActivity: Date.now(),
      startTime: Date.now(),
      wsEndpoint: 'ws://127.0.0.1:9333/devtools/browser/local-1',
      config: {},
      sessionId: SESSION_ID,
      userDataDir: '/tmp/pus-remote-launch-test/user-data',
    });
    const closeSessionSpy = vi.spyOn(staticProvider, 'closeSession');

    const result = await closeBrowser(state, SESSION_ID);

    expect(result).toBe(true);
    expect(closeSessionSpy).not.toHaveBeenCalled();
    expect(browser.close).toHaveBeenCalledTimes(1);
  });
});
