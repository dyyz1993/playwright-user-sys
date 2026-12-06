/**
 * 机器端：心跳携带活跃会话列表 + 「会话创建后从未接入」超时 单元测试
 * 浏览器启动依赖（puppeteer / 代理 / 指纹 / 截图等）全部 mock，只验证生命周期逻辑
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockConfig = vi.hoisted(() => ({
  CONFIG: {
    maxSessions: 10,
    sessionTimeout: 1000,
    disconnectionTimeout: 10000,
    activityReportInterval: 3000,
    sessionActivityTimeout: 10000,
    chromePath: '/fake/chrome',
    dataDir: '/tmp/pus-connect-timeout-test',
  },
}));

vi.mock('../../../machine/config.js', () => ({ CONFIG: mockConfig.CONFIG, default: mockConfig.CONFIG }));

const mockLaunch = vi.hoisted(() => vi.fn());

// 外部 CJS 依赖：源码按 `import x from 'mod'` 后再取 `x.default`，mock 需要多包一层 default
vi.mock('puppeteer-extra', () => ({
  default: { default: { launch: mockLaunch }, launch: mockLaunch },
}));

vi.mock('proxy-chain', () => ({
  default: {
    default: { anonymizeProxy: vi.fn(async (p: string) => p) },
    anonymizeProxy: vi.fn(async (p: string) => p),
  },
}));

vi.mock('../../../machine/browser-utils.js', () => ({
  calculateUserDataDir: vi.fn(() => '/tmp/pus-connect-timeout-test/user-data'),
  ensureUserDataDir: vi.fn(),
  generateFingerprint: vi.fn(() => null),
  applyFingerprintToPage: vi.fn(),
}));

vi.mock('../../../machine/browser-target-handlers.js', () => ({
  handleTargetChangeHandler: vi.fn(() => vi.fn()),
  createDisconnectHandler: vi.fn(() => vi.fn()),
  attachPageInitHandlers: vi.fn(async () => {}),
}));

vi.mock('../../../machine/session_handlers/puppeteer-config.js', () => ({
  convertPuppeteerOptions: vi.fn(async () => ({})),
}));

vi.mock('../../../machine/session_handlers/page-inject.js', () => ({
  injectFocusinScript: vi.fn(async () => {}),
  injectMouseTrackingScript: vi.fn(async () => {}),
}));

vi.mock('../../../machine/services/file.service.js', () => ({
  fileService: { cleanupSessionFiles: vi.fn(async () => {}) },
}));

// pid 登记表有自己的单测；这里 mock 掉，避免 launchBrowser 往真实文件系统写 pid 文件
vi.mock('../../../machine/browser-pid-registry.js', () => ({
  recordBrowserPid: vi.fn(() => true),
  removeBrowserPid: vi.fn(),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { ConnectionManager } from '../../../machine/grpc/connection-manager.js';

// ==============================
// gRPC ConnectionManager：心跳携带 active_session_ids
// ==============================
vi.mock('../../../machine/grpc/system-info.js', () => ({
  getCpuUsage: vi.fn().mockReturnValue(45.5),
  getCpuUsages: vi.fn().mockReturnValue({ cpu: 45.5, hostCpu: 45.5 }),
  getMemoryUsage: vi.fn().mockReturnValue(62.3),
  getDiskUsage: vi.fn().mockResolvedValue(55.1),
}));

vi.mock('../../../machine/health.service.js', () => ({
  setGrpcConnected: vi.fn(),
}));

vi.mock('../../../machine/browser.service.js', () => ({
  browserService: {
    getActiveSessions: vi.fn().mockReturnValue(3),
    sessionKeys: vi.fn().mockReturnValue(['s-1', 's-2', 's-3']),
    sessionLastActivity: vi.fn().mockReturnValue([1000, 2000, 0]),
    closeBrowser: vi.fn().mockResolvedValue(true),
    closeAllBrowsers: vi.fn().mockResolvedValue(undefined),
    takeScreenshot: vi.fn().mockResolvedValue('http://example.com/screenshot.png'),
  },
}));

describe('machine/grpc ConnectionManager - 心跳携带 active_session_ids', () => {
  let cm: InstanceType<typeof ConnectionManager>;
  let mockCall: { write: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    cm = new ConnectionManager('machine-001', vi.fn(), vi.fn());
    cm.setConnected(true);
    mockCall = { write: vi.fn().mockReturnValue(true), on: vi.fn() };
    cm.setCall(mockCall as unknown as Parameters<ConnectionManager['setCall']>[0]);
  });

  function lastHeartbeat(): Record<string, unknown> {
    const messages = mockCall.write.mock.calls.map((c) => c[0] as { heartbeat?: Record<string, unknown> });
    const withHeartbeat = messages.filter((m) => m.heartbeat);
    return withHeartbeat[withHeartbeat.length - 1].heartbeat;
  }

  it('CT-01: 首次心跳带 active_session_ids，且与 active_sessions 数量一致', async () => {
    await cm.sendInitialHeartbeat();

    expect(lastHeartbeat().active_sessions).toBe(3);
    expect(lastHeartbeat().active_session_ids).toEqual(['s-1', 's-2', 's-3']);
  });

  it('CT-02: 周期心跳带 active_session_ids', async () => {
    await (cm as unknown as { sendHeartbeat(): Promise<void> }).sendHeartbeat();

    expect(lastHeartbeat().active_session_ids).toEqual(['s-1', 's-2', 's-3']);
  });

  it('CT-03: 心跳请求的响应带 active_session_ids', async () => {
    await (
      cm as unknown as { handleManagerMessage(_message: Record<string, unknown>): Promise<void> }
    ).handleManagerMessage({ heartbeat_request: { timestamp: 1 } });

    expect(lastHeartbeat().active_session_ids).toEqual(['s-1', 's-2', 's-3']);
  });

  it('CT-04: 机器上没有会话时上报空列表', async () => {
    const { browserService } = await import('../../../machine/browser.service.js');
    vi.mocked(browserService.sessionKeys).mockReturnValue([]);
    vi.mocked(browserService.getActiveSessions).mockReturnValue(0);

    await cm.sendInitialHeartbeat();

    expect(lastHeartbeat()).toMatchObject({ active_sessions: 0, active_session_ids: [] });
  });
});

// ==============================
// 「创建后从未接入」超时
// ==============================
describe('machine 会话创建后从未接入超时', () => {
  let launchBrowser: typeof import('../../../machine/browser-lifecycle.js').launchBrowser;
  let closeBrowserFn: typeof import('../../../machine/browser-lifecycle.js').closeBrowser;
  let cleanupFailedLaunch: typeof import('../../../machine/browser-lifecycle.js').cleanupFailedLaunch;
  let handleConnection: typeof import('../../../machine/browser-connection.js').handleConnection;
  let state: import('../../../machine/browser-lifecycle.js').LifecycleState;
  let fakeBrowser: {
    pages: () => Promise<unknown[]>;
    on: ReturnType<typeof vi.fn>;
    wsEndpoint: () => string;
    close: ReturnType<typeof vi.fn>;
  };
  let closeBrowserSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockConfig.CONFIG.sessionTimeout = 1000;
    vi.useFakeTimers();

    const lifecycle = await import('../../../machine/browser-lifecycle.js');
    launchBrowser = lifecycle.launchBrowser;
    closeBrowserFn = lifecycle.closeBrowser;
    cleanupFailedLaunch = lifecycle.cleanupFailedLaunch;
    handleConnection = (await import('../../../machine/browser-connection.js')).handleConnection;

    const page = {
      evaluateOnNewDocument: vi.fn(async () => {}),
      evaluate: vi.fn(async () => {}),
      setViewport: vi.fn(async () => {}),
      setCookie: vi.fn(async () => {}),
      goto: vi.fn(async () => {}),
      // viewer 的标签页跟踪要拿主页面的 targetId；主页面还会挂 dialog 监听
      target: vi.fn(() => ({ _targetId: 'target-primary' })),
      on: vi.fn(),
    };
    fakeBrowser = {
      pages: vi.fn(async () => [page]),
      on: vi.fn(),
      wsEndpoint: vi.fn(() => 'ws://127.0.0.1:9333/devtools/browser/abc'),
      close: vi.fn(async () => {}),
      process: vi.fn(() => ({ pid: 4242 })),
    };
    mockLaunch.mockResolvedValue(fakeBrowser);

    state = {
      sessions: new Map(),
      connections: new Map(),
      disconnectionTimers: new Map(),
      connectTimers: new Map(),
      userSharedBrowsers: new Map(),
      closingSessions: new Map(),
      emit: vi.fn(),
      takeScreenshot: vi.fn(async () => 'http://example.com/s.jpg'),
      closeBrowser: vi.fn((sessionId: string) => closeBrowserFn(state, sessionId)),
    };
    closeBrowserSpy = state.closeBrowser as unknown as ReturnType<typeof vi.fn>;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** closeBrowser 内部有 500ms 真实等待，假定时器下需要推进时间才能走完 */
  async function closeViaState(sessionId: string): Promise<void> {
    const closing = state.closeBrowser(sessionId);
    await vi.advanceTimersByTimeAsync(500);
    await closing;
  }

  it('CT-05: 浏览器启动后为会话登记等待接入定时器', async () => {
    await launchBrowser(state, 'sess-never');

    expect(state.sessions.has('sess-never')).toBe(true);
    expect(state.connectTimers.has('sess-never')).toBe(true);
    expect(closeBrowserSpy).not.toHaveBeenCalled();
  });

  it('CT-06: 超时仍无客户端接入 → 关闭浏览器、上报 sessionClosed、清理会话与定时器', async () => {
    const { logger } = await import('@shared/utils/logger.js');
    await launchBrowser(state, 'sess-never');

    await vi.advanceTimersByTimeAsync(999);
    expect(closeBrowserSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(closeBrowserSpy).toHaveBeenCalledWith('sess-never');
    await vi.advanceTimersByTimeAsync(500); // closeBrowser 内部等待浏览器进程退出

    expect(fakeBrowser.close).toHaveBeenCalled();
    expect(state.sessions.has('sess-never')).toBe(false);
    expect(state.connections.has('sess-never')).toBe(false);
    expect(state.connectTimers.size).toBe(0);
    expect(state.emit).toHaveBeenCalledWith('sessionClosed', 'sess-never', expect.any(Number));
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('会话创建后超时无客户端接入'));
  });

  it('CT-07: 超时前会话已不存在（已被其它路径关闭）→ 定时器到期不再关闭', async () => {
    await launchBrowser(state, 'sess-gone');
    await closeViaState('sess-gone');
    closeBrowserSpy.mockClear();

    await vi.advanceTimersByTimeAsync(2000);

    expect(closeBrowserSpy).not.toHaveBeenCalled();
  });

  it('CT-08: 客户端接入后清除定时器，超时不再关闭浏览器', async () => {
    await launchBrowser(state, 'sess-connected');

    handleConnection(state, 'sess-connected');

    expect(state.connectTimers.has('sess-connected')).toBe(false);
    expect(state.connections.has('sess-connected')).toBe(true);
    expect(state.emit).toHaveBeenCalledWith('sessionConnected', 'sess-connected');

    await vi.advanceTimersByTimeAsync(5000);

    expect(closeBrowserSpy).not.toHaveBeenCalled();
    expect(fakeBrowser.close).not.toHaveBeenCalled();
    expect(state.sessions.has('sess-connected')).toBe(true);
  });

  it('CT-09: 会话关闭后定时器被清理（closeBrowser 路径）', async () => {
    await launchBrowser(state, 'sess-closed');
    expect(state.connectTimers.has('sess-closed')).toBe(true);

    await closeViaState('sess-closed');

    expect(state.connectTimers.has('sess-closed')).toBe(false);
    expect(state.disconnectionTimers.has('sess-closed')).toBe(false);
  });

  it('CT-10: 启动失败清理会话状态时也会清掉定时器', async () => {
    await launchBrowser(state, 'sess-fail');
    expect(state.connectTimers.has('sess-fail')).toBe(true);

    await cleanupFailedLaunch(state, 'sess-fail');

    expect(state.connectTimers.has('sess-fail')).toBe(false);
  });

  it('CT-11: CONFIG.sessionTimeout <= 0 时关闭该超时，不登记定时器', async () => {
    mockConfig.CONFIG.sessionTimeout = 0;

    await launchBrowser(state, 'sess-off');

    expect(state.connectTimers.size).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(closeBrowserSpy).not.toHaveBeenCalled();
    expect(state.sessions.has('sess-off')).toBe(true);
  });

  it('CT-12: 多个会话互不影响：只关闭超时未接入的那个', async () => {
    await launchBrowser(state, 'sess-a');
    await launchBrowser(state, 'sess-b');
    handleConnection(state, 'sess-b');

    await vi.advanceTimersByTimeAsync(1500);

    expect(closeBrowserSpy).toHaveBeenCalledTimes(1);
    expect(closeBrowserSpy).toHaveBeenCalledWith('sess-a');
    expect(state.sessions.has('sess-a')).toBe(false);
    expect(state.sessions.has('sess-b')).toBe(true);
  });
});
