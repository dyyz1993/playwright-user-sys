/**
 * 机器端：closeBrowser 带上关闭原因（#99 / #100）
 * 机器主动回收（空闲超时 / 资源紧张）时 sessionClosed 事件的第三个参数是原因，
 * 没有原因时事件参数与以前完全一致；在途保护（#90）行为不变。
 * 浏览器启动依赖全部 mock；process.kill 被 spy 掉，不会向任何真实进程发信号
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';

const mockConfig = vi.hoisted(() => ({
  CONFIG: {
    maxSessions: 10,
    sessionTimeout: 0,
    disconnectionTimeout: 10000,
    activityReportInterval: 3000,
    sessionActivityTimeout: 1800000,
    sessionIdleReclaimMinMs: 300000,
    chromePath: '/fake/chrome',
    dataDir: '',
  },
}));

vi.mock('../../../machine/config.js', () => ({ CONFIG: mockConfig.CONFIG, default: mockConfig.CONFIG }));

vi.mock('../../../machine/browser-utils.js', () => ({
  calculateUserDataDir: vi.fn(),
  ensureUserDataDir: vi.fn(),
  generateFingerprint: vi.fn(() => null),
  applyFingerprintToPage: vi.fn(),
  getUserDataRoot: () => '/fake/user-data',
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

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('puppeteer-extra', () => ({
  default: { default: { launch: vi.fn() }, launch: vi.fn() },
}));

vi.mock('proxy-chain', () => ({
  default: {
    default: { anonymizeProxy: vi.fn(async (p: string) => p) },
    anonymizeProxy: vi.fn(async (p: string) => p),
  },
}));

vi.mock('../../../machine/browser-pid-registry.js', () => ({
  recordBrowserPid: vi.fn(),
  removeBrowserPid: vi.fn(),
}));

import { closeBrowser, type LifecycleState } from '../../../machine/browser-lifecycle.js';
import type { SessionInfo } from '../../../machine/types.js';

const T0 = 1_700_000_000_000;

let state: LifecycleState;
interface FakeBrowser {
  close: ReturnType<typeof vi.fn>;
  process?: () => { pid: number } | null;
}
let fakeBrowser: FakeBrowser;

function addSession(sessionId: string, connectedSeconds: number = 0): void {
  const now = Date.now();
  state.sessions.set(sessionId, {
    port: 9333,
    browser: fakeBrowser as unknown as SessionInfo['browser'],
    path: '/devtools/browser/abc',
    lastActivity: now,
    startTime: now - connectedSeconds * 1000,
    wsEndpoint: 'ws://127.0.0.1:9333/devtools/browser/abc',
    config: {},
    userId: 5,
    sessionId,
    sharedUserData: false,
  } as SessionInfo);
  if (connectedSeconds > 0) {
    state.connections.set(sessionId, {
      connectedAt: now - connectedSeconds * 1000,
      lastActivity: now,
      totalConnectedTime: 0,
    });
  }
}

/** sessionClosed 事件的全部调用参数 */
function sessionClosedCalls(): unknown[][] {
  const emit = state.emit as unknown as ReturnType<typeof vi.fn>;
  return emit.mock.calls.filter(([event]) => event === 'sessionClosed');
}

/** 关闭并等它走完（closeBrowser 内部有 500ms 真实等待，假定时器下推进时间） */
async function closeAndWait(sessionId: string, reason?: 'idle_timeout' | 'resource_pressure'): Promise<boolean> {
  const closing = closeBrowser(state, sessionId, reason);
  await vi.advanceTimersByTimeAsync(500);
  return closing;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  fakeBrowser = { close: vi.fn(async () => {}) };
  const emitter = new EventEmitter();
  state = {
    sessions: new Map(),
    connections: new Map(),
    disconnectionTimers: new Map(),
    connectTimers: new Map(),
    userSharedBrowsers: new Map(),
    closingSessions: new Map(),
    emit: vi.fn((event: string, ...args: unknown[]) => emitter.emit(event, ...args)),
    takeScreenshot: vi.fn(async () => undefined),
    closeBrowser: vi.fn((sessionId: string, reason?: 'idle_timeout' | 'resource_pressure') =>
      closeBrowser(state, sessionId, reason)
    ),
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('closeBrowser 的关闭原因（M3）', () => {
  it('CR-01: closeBrowser(state, id, "idle_timeout") → sessionClosed 的第三个参数是 idle_timeout', async () => {
    addSession('sess-idle', 30);
    await expect(closeAndWait('sess-idle', 'idle_timeout')).resolves.toBe(true);

    const calls = sessionClosedCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(['sessionClosed', 'sess-idle', expect.any(Number), 'idle_timeout']);
  });

  it('CR-02: closeBrowser(state, id, "resource_pressure") → 第三个参数是 resource_pressure', async () => {
    addSession('sess-pressure', 5);
    await expect(closeAndWait('sess-pressure', 'resource_pressure')).resolves.toBe(true);

    // 已连接会话的时长取 totalConnectedTime：它只在断开时累加，连接中被回收时还是 0
    expect(sessionClosedCalls()[0]).toEqual(['sessionClosed', 'sess-pressure', 0, 'resource_pressure']);
  });

  it('CR-03: 不带原因时事件参数和以前一致（只有 sessionId、时长两个参数，不多出 undefined）', async () => {
    addSession('sess-plain', 7);
    await expect(closeAndWait('sess-plain')).resolves.toBe(true);

    const calls = sessionClosedCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(3);
    expect(calls[0]).toEqual(['sessionClosed', 'sess-plain', 0]);
  });

  it('CR-03b: 没有连接记录的会话：时长取「创建到现在」，仍然只有两个参数', async () => {
    addSession('sess-nobody');
    vi.setSystemTime(T0 + 42_000);
    await expect(closeAndWait('sess-nobody')).resolves.toBe(true);

    expect(sessionClosedCalls()[0]).toEqual(['sessionClosed', 'sess-nobody', 42]);
  });

  it('CR-04: 不带原因的关闭正在进行，这时来了带原因的 → 复用在途 Promise，事件不带原因（先到的为准）', async () => {
    addSession('sess-race', 3);
    const plain = closeBrowser(state, 'sess-race');
    const withReason = closeBrowser(state, 'sess-race', 'idle_timeout');
    expect(withReason).toBe(plain);
    await vi.advanceTimersByTimeAsync(500);

    await expect(plain).resolves.toBe(true);
    await expect(withReason).resolves.toBe(true);
    const calls = sessionClosedCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(3);
    expect(fakeBrowser.close).toHaveBeenCalledTimes(1);
  });

  it('CR-05: 带原因的关闭正在进行，再来一次也不重复：事件只发一次、带原因', async () => {
    addSession('sess-race', 3);
    const first = closeBrowser(state, 'sess-race', 'resource_pressure');
    const second = closeBrowser(state, 'sess-race', 'idle_timeout');
    expect(second).toBe(first);
    await vi.advanceTimersByTimeAsync(500);

    await expect(first).resolves.toBe(true);
    expect(sessionClosedCalls()).toEqual([['sessionClosed', 'sess-race', 0, 'resource_pressure']]);
  });

  it('CR-06: 带原因关闭一个不存在的会话 → false，不发事件', async () => {
    await expect(closeBrowser(state, 'sess-missing', 'idle_timeout')).resolves.toBe(false);
    expect(sessionClosedCalls()).toHaveLength(0);
  });

  it('CR-07: 浏览器 close() 抛错 → 走兜底强杀路径，仍然成功并且事件带原因', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill);
    fakeBrowser.close = vi.fn(async () => {
      throw new Error('browser hung');
    });
    fakeBrowser.process = () => ({ pid: 4242 });
    addSession('sess-hung', 9);

    await expect(closeAndWait('sess-hung', 'resource_pressure')).resolves.toBe(true);
    killSpy.mockRestore();

    expect(sessionClosedCalls()).toEqual([['sessionClosed', 'sess-hung', 0, 'resource_pressure']]);
  });

  it('CR-08: 关闭完成后会话、连接、定时器都清掉，之后再关返回 false', async () => {
    addSession('sess-clean', 2);
    state.disconnectionTimers.set(
      'sess-clean',
      setTimeout(() => {}, 100_000)
    );

    await expect(closeAndWait('sess-clean', 'idle_timeout')).resolves.toBe(true);

    expect(state.sessions.has('sess-clean')).toBe(false);
    expect(state.connections.has('sess-clean')).toBe(false);
    expect(state.disconnectionTimers.has('sess-clean')).toBe(false);
    expect(state.closingSessions.size).toBe(0);
    await expect(closeBrowser(state, 'sess-clean', 'idle_timeout')).resolves.toBe(false);
    expect(sessionClosedCalls()).toHaveLength(1);
  });
});
