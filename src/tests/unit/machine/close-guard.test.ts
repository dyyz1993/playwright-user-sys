/**
 * 机器端：closeBrowser 在途保护（#90 closed 上报两次）+ pid 文件的删除（#93）
 * 浏览器启动依赖全部 mock；process.kill 被 spy 掉，不会向任何真实进程发信号
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';

const mockConfig = vi.hoisted(() => ({
  CONFIG: {
    maxSessions: 10,
    sessionTimeout: 0,
    disconnectionTimeout: 10000,
    activityReportInterval: 3000,
    sessionActivityTimeout: 10000,
    chromePath: '/fake/chrome',
    dataDir: '',
  },
}));

vi.mock('../../../machine/config.js', () => ({ CONFIG: mockConfig.CONFIG, default: mockConfig.CONFIG }));

const mockUserDataRoot = vi.hoisted(() => ({ root: '' }));

vi.mock('../../../machine/browser-utils.js', () => ({
  calculateUserDataDir: vi.fn(),
  ensureUserDataDir: vi.fn(),
  generateFingerprint: vi.fn(() => null),
  applyFingerprintToPage: vi.fn(),
  getUserDataRoot: () => mockUserDataRoot.root,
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

import { closeBrowser, cleanupFailedLaunch, type LifecycleState } from '../../../machine/browser-lifecycle.js';
import { recordBrowserPid, getBrowserPidDir } from '../../../machine/browser-pid-registry.js';
import type { SessionInfo } from '../../../machine/types.js';

const BROWSER_PID = 4242;

interface FakeBrowser {
  close: ReturnType<typeof vi.fn>;
  process: () => { pid: number } | null;
}

let tmpRoot: string;
let state: LifecycleState;
let fakeBrowser: FakeBrowser;
let killSpy: ReturnType<typeof vi.spyOn>;
let killCalls: Array<{ pid: number; signal: string }>;

function addSession(sessionId: string, overrides: Partial<SessionInfo> = {}): string {
  const userDataDir = path.join(mockUserDataRoot.root, '5', 'sessions', sessionId);
  fs.mkdirSync(userDataDir, { recursive: true });
  state.sessions.set(sessionId, {
    port: 9333,
    browser: fakeBrowser as unknown as SessionInfo['browser'],
    path: '/devtools/browser/abc',
    lastActivity: Date.now(),
    startTime: Date.now() - 1000,
    wsEndpoint: 'ws://127.0.0.1:9333/devtools/browser/abc',
    config: {},
    fingerprint: undefined,
    userId: 5,
    sessionId,
    sharedUserData: false,
    userDataDir,
    ...overrides,
  } as SessionInfo);
  return userDataDir;
}

function pidFileOf(sessionId: string): string {
  return path.join(getBrowserPidDir(), `${sessionId}.json`);
}

function sessionClosedCount(): number {
  const emit = state.emit as unknown as ReturnType<typeof vi.fn>;
  return emit.mock.calls.filter(([event]) => event === 'sessionClosed').length;
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-close-guard-'));
  mockConfig.CONFIG.dataDir = path.join(tmpRoot, 'data');
  mockUserDataRoot.root = path.join(tmpRoot, 'data', 'user-data');

  killCalls = [];
  // 假的浏览器进程号不是真实进程：拦截 process.kill，只记录、不发送任何信号
  killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
    killCalls.push({ pid, signal: String(signal) });
    return true;
  }) as typeof process.kill);

  fakeBrowser = {
    close: vi.fn(async () => {}),
    process: () => ({ pid: BROWSER_PID }),
  };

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
    closeBrowser: vi.fn((sessionId: string) => closeBrowser(state, sessionId)),
  };
});

afterEach(() => {
  killSpy.mockRestore();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe('closeBrowser 在途保护', () => {
  it('CB-01: 两个并发的 closeBrowser → browser.close() 只调用一次、sessionClosed 只 emit 一次、两个调用都得到 true', async () => {
    addSession('sess-a');

    const [first, second] = await Promise.all([closeBrowser(state, 'sess-a'), closeBrowser(state, 'sess-a')]);

    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(fakeBrowser.close).toHaveBeenCalledTimes(1);
    expect(sessionClosedCount()).toBe(1);
    expect(state.sessions.has('sess-a')).toBe(false);
    expect(state.closingSessions.size).toBe(0);
  });

  it('CB-01b: 关闭进行中时又来了三次调用 → 都拿到同一个结果，仍然只关一次', async () => {
    addSession('sess-b');
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fakeBrowser.close.mockImplementation(async () => {
      await gate;
    });

    const first = closeBrowser(state, 'sess-b');
    const later = [closeBrowser(state, 'sess-b'), closeBrowser(state, 'sess-b'), closeBrowser(state, 'sess-b')];
    expect(state.closingSessions.get('sess-b')).toBeDefined();
    release();

    await expect(Promise.all([first, ...later])).resolves.toEqual([true, true, true, true]);
    expect(fakeBrowser.close).toHaveBeenCalledTimes(1);
    expect(sessionClosedCount()).toBe(1);
  });

  it('CB-02: 关闭完成之后再调用 → false（会话不存在），行为不变', async () => {
    addSession('sess-c');
    await expect(closeBrowser(state, 'sess-c')).resolves.toBe(true);

    await expect(closeBrowser(state, 'sess-c')).resolves.toBe(false);
    expect(fakeBrowser.close).toHaveBeenCalledTimes(1);
    expect(sessionClosedCount()).toBe(1);
  });

  it('CB-03: 关闭过程中抛错 → 在途标记被清掉，调用方得到 false，之后的调用不会被卡住', async () => {
    addSession('sess-d');
    state.emit.mockImplementation(() => {
      throw new Error('emit failed');
    });

    await expect(closeBrowser(state, 'sess-d')).resolves.toBe(false);
    expect(state.closingSessions.has('sess-d')).toBe(false);
    expect(state.sessions.has('sess-d')).toBe(false);
    expect(sessionClosedCount()).toBe(1);

    await expect(closeBrowser(state, 'sess-d')).resolves.toBe(false);
  });

  it('CB-03b: 外层逻辑抛出（非业务 catch 覆盖的错误）→ 在途标记同样被清掉', async () => {
    addSession('sess-e', { sharedUserData: true });
    // 失败分支里清理共享记录这一步再抛错 → 整个关闭 Promise 以 rejection 结束
    state.userSharedBrowsers = new (class extends Map<number, string> {
      override delete(): boolean {
        throw new Error('map delete failed');
      }
    })();
    state.emit.mockImplementation(() => {
      throw new Error('emit failed');
    });

    await expect(closeBrowser(state, 'sess-e')).rejects.toThrow('map delete failed');
    expect(state.closingSessions.has('sess-e')).toBe(false);
    await expect(closeBrowser(state, 'sess-e')).resolves.toBe(false);
  });
});

describe('浏览器 pid 文件的删除', () => {
  it('CB-04a: 关闭成功路径 → pid 文件不存在', async () => {
    const userDataDir = addSession('sess-ok');
    expect(recordBrowserPid('sess-ok', BROWSER_PID, userDataDir)).toBe(true);
    expect(fs.existsSync(pidFileOf('sess-ok'))).toBe(true);

    await closeBrowser(state, 'sess-ok');

    expect(fs.existsSync(pidFileOf('sess-ok'))).toBe(false);
  });

  it('CB-04b: 关闭失败路径（browser.close 抛错，走 SIGKILL 兜底）→ pid 文件不存在', async () => {
    const userDataDir = addSession('sess-fail');
    recordBrowserPid('sess-fail', BROWSER_PID, userDataDir);
    fakeBrowser.close.mockRejectedValue(new Error('close failed'));

    await expect(closeBrowser(state, 'sess-fail')).resolves.toBe(true);
    expect(killCalls).toEqual([{ pid: BROWSER_PID, signal: 'SIGKILL' }]);
    expect(fs.existsSync(pidFileOf('sess-fail'))).toBe(false);
  });

  it('CB-04c: 关闭进入失败的 catch 分支 → pid 文件不存在', async () => {
    const userDataDir = addSession('sess-catch');
    recordBrowserPid('sess-catch', BROWSER_PID, userDataDir);
    state.emit.mockImplementation(() => {
      throw new Error('emit failed');
    });

    await closeBrowser(state, 'sess-catch');

    expect(fs.existsSync(pidFileOf('sess-catch'))).toBe(false);
  });

  it('CB-04d: cleanupFailedLaunch 之后 → pid 文件不存在', async () => {
    const userDataDir = addSession('sess-launch-fail');
    recordBrowserPid('sess-launch-fail', BROWSER_PID, userDataDir);

    await cleanupFailedLaunch(state, 'sess-launch-fail');

    expect(fakeBrowser.close).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(pidFileOf('sess-launch-fail'))).toBe(false);
    expect(state.sessions.has('sess-launch-fail')).toBe(false);
  });
});
