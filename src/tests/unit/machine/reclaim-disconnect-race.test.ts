/**
 * 机器端回收会话时的「客户端断开」（端到端实测 2026-12-06）
 * 机器端回收（空闲超时 / 资源紧张）时会关浏览器，还连着的客户端连接会跟着一起断。
 * 这不是「用户断开」：handleDisconnection 不能因此上报 disconnected、也不能起断连定时器。
 * 否则管理端先收到 disconnected 并按终态结算，随后带原因的 closed 被跳过，会话被记成普通的 disconnected，
 * 回收原因和 session.expired 都丢了。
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
import { handleDisconnection } from '../../../machine/browser-connection.js';
import type { SessionInfo } from '../../../machine/types.js';

const T0 = 1_700_000_000_000;

let state: LifecycleState;
let fakeBrowser: { close: ReturnType<typeof vi.fn> };
const closeFn = vi.fn(async () => true);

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

function emits(event: string): unknown[][] {
  const emit = state.emit as unknown as ReturnType<typeof vi.fn>;
  return emit.mock.calls.filter(([name]) => name === event);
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

describe('机器端回收时的客户端断开', () => {
  it.each([
    ['idle_timeout', '空闲超时'],
    ['resource_pressure', '资源紧张'],
  ])('RD-01（%s）：回收关闭进行中，客户端连接断开 → 不上报 disconnected、不设断连定时器', async (reason) => {
    addSession('sess-reclaimed', 30);
    // 先让浏览器关一会儿（关闭在途），期间就是客户端 socket 被关、proxy 调 handleDisconnection 的时刻
    const closing = closeBrowser(state, 'sess-reclaimed', reason);
    await vi.advanceTimersByTimeAsync(100);

    handleDisconnection(state, 'sess-reclaimed', closeFn);

    expect(emits('sessionDisconnected')).toHaveLength(0);
    expect(state.disconnectionTimers.size).toBe(0);

    await vi.advanceTimersByTimeAsync(600);
    await expect(closing).resolves.toBe(true);
    // 关闭完成后只上报一次带原因的 closed
    expect(emits('sessionClosed')).toEqual([['sessionClosed', 'sess-reclaimed', expect.any(Number), reason]]);
  });

  it('RD-05: 线上 BrowserService.getState() 每次返回新的对象字面量（共用同一批 Map）：关闭和断开处理拿到的是两个不同的 state 对象，仍然要认得出这次回收', async () => {
    addSession('sess-two-states', 30);
    // 和 BrowserService.getState() 一样：两个对象、同一批 Map
    const stateForClose = { ...state };
    const stateForDisconnect = { ...state };

    const closing = closeBrowser(stateForClose, 'sess-two-states', 'idle_timeout');
    await vi.advanceTimersByTimeAsync(100);

    handleDisconnection(stateForDisconnect, 'sess-two-states', closeFn);

    expect(emits('sessionDisconnected')).toHaveLength(0);
    expect(state.disconnectionTimers.size).toBe(0);
    await vi.advanceTimersByTimeAsync(600);
    await closing;
  });

  it('RD-02: 回收完成后标记清掉，之后同一会话 ID 再断开仍按用户断开处理', async () => {
    addSession('sess-again', 30);
    const closing = closeBrowser(state, 'sess-again', 'idle_timeout');
    await vi.advanceTimersByTimeAsync(600);
    await closing;

    addSession('sess-again', 5);
    handleDisconnection(state, 'sess-again', closeFn);

    expect(emits('sessionDisconnected')).toHaveLength(1);
    expect(state.disconnectionTimers.size).toBe(1);
  });

  it('RD-03: 没有回收在进行时，handleDisconnection 行为不变：上报 disconnected 并设定时器', () => {
    addSession('sess-user', 30);

    handleDisconnection(state, 'sess-user', closeFn);

    expect(emits('sessionDisconnected')).toHaveLength(1);
    expect(state.disconnectionTimers.size).toBe(1);
  });

  it('RD-04: 不带原因的关闭（显式释放等）进行中 → 客户端断开仍按用户断开上报（行为不变）', async () => {
    addSession('sess-release', 30);
    const closing = closeBrowser(state, 'sess-release');
    await vi.advanceTimersByTimeAsync(100);

    handleDisconnection(state, 'sess-release', closeFn);

    expect(emits('sessionDisconnected')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(600);
    await closing;
  });
});
