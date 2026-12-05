/**
 * 机器端：浏览器 pid 登记表（#93 机器端被强杀后 Chrome 成为孤儿）
 * 进程探测 / 读命令行 / 发信号全部注入假实现，不启动、不结束任何真实进程
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockConfig = vi.hoisted(() => ({
  CONFIG: {
    dataDir: '',
  },
}));

vi.mock('../../../machine/config.js', () => ({ CONFIG: mockConfig.CONFIG, default: mockConfig.CONFIG }));

const mockUserDataRoot = vi.hoisted(() => ({ root: '' }));

vi.mock('../../../machine/browser-utils.js', () => ({
  getUserDataRoot: () => mockUserDataRoot.root,
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  recordBrowserPid,
  removeBrowserPid,
  cleanupOrphanBrowsers,
  getBrowserPidDir,
  type ProcessProbe,
} from '../../../machine/browser-pid-registry.js';

const DEAD_OWNER = 99999999;
const BROWSER_PID = 4242;
const SIBLING_OWNER = 31337;

let tmpRoot: string;
let pidDir: string;
let userDataRoot: string;

/** 假的进程表：key = pid，value = 命令行 */
let processes: Map<number, string>;
let signals: Array<{ pid: number; signal: string }>;
let probe: ProcessProbe;

function pidFile(sessionId: string): string {
  return path.join(pidDir, `${sessionId}.json`);
}

function writeRecord(sessionId: string, record: Record<string, unknown>): void {
  fs.mkdirSync(pidDir, { recursive: true });
  fs.writeFileSync(pidFile(sessionId), JSON.stringify(record));
}

async function runCleanup(overrides: Partial<ProcessProbe> = {}) {
  return cleanupOrphanBrowsers({ probe: { ...probe, ...overrides }, exitTimeoutMs: 0 });
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-pid-registry-'));
  mockConfig.CONFIG.dataDir = path.join(tmpRoot, 'data');
  userDataRoot = path.join(tmpRoot, 'data', 'user-data');
  mockUserDataRoot.root = userDataRoot;
  fs.mkdirSync(userDataRoot, { recursive: true });
  pidDir = getBrowserPidDir();
  // PB-09 需要「目录不存在」的初始状态，用例里自己建目录

  processes = new Map();
  signals = [];
  probe = {
    isProcessAlive: (pid) => processes.has(pid),
    readProcessCommandLine: (pid) => processes.get(pid) ?? '',
    killProcess: (pid) => {
      signals.push({ pid, signal: 'SIGKILL' });
      processes.delete(pid);
    },
    wait: async () => {},
  };
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe('recordBrowserPid / removeBrowserPid', () => {
  it('PB-01: 记录后文件存在且内容正确（pid / ownerPid / userDataDir）；删除后文件不存在', () => {
    const userDataDir = path.join(userDataRoot, 'sessions', 'sess-a');
    recordBrowserPid('sess-a', BROWSER_PID, userDataDir);

    expect(fs.existsSync(pidFile('sess-a'))).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(pidFile('sess-a'), 'utf-8')) as Record<string, unknown>;
    expect(parsed.pid).toBe(BROWSER_PID);
    expect(parsed.ownerPid).toBe(process.pid);
    expect(parsed.userDataDir).toBe(userDataDir);
    expect(typeof parsed.recordedAt).toBe('number');

    removeBrowserPid('sess-a');
    expect(fs.existsSync(pidFile('sess-a'))).toBe(false);
  });

  it('PB-02: 不合法的 sessionId 不记录，数据目录外没有多出任何文件', () => {
    const before = fs.readdirSync(tmpRoot);
    recordBrowserPid('../../escape', BROWSER_PID, path.join(userDataRoot, 'sessions', 'x'));
    recordBrowserPid('a/b', BROWSER_PID, path.join(userDataRoot, 'sessions', 'x'));
    recordBrowserPid('has space', BROWSER_PID, path.join(userDataRoot, 'sessions', 'x'));
    recordBrowserPid('x'.repeat(129), BROWSER_PID, path.join(userDataRoot, 'sessions', 'x'));
    recordBrowserPid('', BROWSER_PID, path.join(userDataRoot, 'sessions', 'x'));

    expect(fs.readdirSync(tmpRoot)).toEqual(before);
    expect(fs.existsSync(path.join(tmpRoot, 'data', 'run', 'browser-pids'))).toBe(false);
  });
});

describe('cleanupOrphanBrowsers', () => {
  it('PB-03: owner 已死、目标进程活着、命令行含记录的 user-data-dir 且目录在数据根内 → 发一次 SIGKILL，文件被删，killed = 1', async () => {
    const userDataDir = path.join(userDataRoot, '7', 'sessions', 'sess-ok');
    processes.set(BROWSER_PID, `/opt/chrome --user-data-dir=${userDataDir} --no-first-run`);
    writeRecord('sess-ok', { pid: BROWSER_PID, ownerPid: DEAD_OWNER, userDataDir, recordedAt: Date.now() });

    const stats = await runCleanup();

    expect(stats).toEqual({ killed: 1, skipped: 0, removed: 0 });
    expect(signals).toEqual([{ pid: BROWSER_PID, signal: 'SIGKILL' }]);
    expect(fs.existsSync(pidFile('sess-ok'))).toBe(false);
  });

  it('PB-04: owner 还活着（兄弟实例）→ 不发信号、不删文件', async () => {
    const userDataDir = path.join(userDataRoot, '7', 'sessions', 'sess-sibling');
    processes.set(SIBLING_OWNER, 'node dist/machine/index.js');
    processes.set(BROWSER_PID, `/opt/chrome --user-data-dir=${userDataDir}`);
    writeRecord('sess-sibling', { pid: BROWSER_PID, ownerPid: SIBLING_OWNER, userDataDir, recordedAt: Date.now() });

    const stats = await runCleanup();

    expect(stats).toEqual({ killed: 0, skipped: 0, removed: 0 });
    expect(signals).toEqual([]);
    expect(fs.existsSync(pidFile('sess-sibling'))).toBe(true);
  });

  it('PB-05: 目标 pid 活着但命令行是别的程序（pid 被复用）→ 不发信号，文件被删，skipped = 1', async () => {
    const userDataDir = path.join(userDataRoot, '7', 'sessions', 'sess-reused');
    processes.set(BROWSER_PID, '/usr/bin/python3 worker.py --user-data-dir=/somewhere/else');
    writeRecord('sess-reused', { pid: BROWSER_PID, ownerPid: DEAD_OWNER, userDataDir, recordedAt: Date.now() });

    const stats = await runCleanup();

    expect(stats).toEqual({ killed: 0, skipped: 1, removed: 0 });
    expect(signals).toEqual([]);
    expect(fs.existsSync(pidFile('sess-reused'))).toBe(false);
  });

  it('PB-06: 记录里的 userDataDir 在数据根之外 → 不发信号，文件被删', async () => {
    const outside = path.join(tmpRoot, 'outside', 'someone-elses-chrome');
    processes.set(
      BROWSER_PID,
      `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${outside}`
    );
    writeRecord('sess-outside', {
      pid: BROWSER_PID,
      ownerPid: DEAD_OWNER,
      userDataDir: outside,
      recordedAt: Date.now(),
    });

    const stats = await runCleanup();

    expect(stats).toEqual({ killed: 0, skipped: 1, removed: 0 });
    expect(signals).toEqual([]);
    expect(fs.existsSync(pidFile('sess-outside'))).toBe(false);
  });

  it('PB-07: 目标进程已不存在 → 不发信号，文件被删', async () => {
    const userDataDir = path.join(userDataRoot, '7', 'sessions', 'sess-gone');
    writeRecord('sess-gone', { pid: BROWSER_PID, ownerPid: DEAD_OWNER, userDataDir, recordedAt: Date.now() });

    const stats = await runCleanup();

    expect(stats).toEqual({ killed: 0, skipped: 0, removed: 1 });
    expect(signals).toEqual([]);
    expect(fs.existsSync(pidFile('sess-gone'))).toBe(false);
  });

  it('PB-08: 坏掉的 pid 文件被删除且不影响后面的文件处理', async () => {
    fs.mkdirSync(pidDir, { recursive: true });
    fs.writeFileSync(pidFile('broken'), '{not json');
    writeRecord('no-pid', { ownerPid: DEAD_OWNER, userDataDir: '/x' });
    writeRecord('bad-pid', { pid: -1, ownerPid: DEAD_OWNER, userDataDir: '/x' });
    writeRecord('empty-dir', { pid: BROWSER_PID + 1, ownerPid: DEAD_OWNER, userDataDir: '', recordedAt: Date.now() });

    const userDataDir = path.join(userDataRoot, '7', 'sessions', 'sess-after');
    processes.set(BROWSER_PID, `/opt/chrome --user-data-dir=${userDataDir}`);
    writeRecord('zz-after', { pid: BROWSER_PID, ownerPid: DEAD_OWNER, userDataDir, recordedAt: Date.now() });

    const stats = await runCleanup();

    expect(fs.existsSync(pidFile('broken'))).toBe(false);
    expect(fs.existsSync(pidFile('no-pid'))).toBe(false);
    expect(fs.existsSync(pidFile('bad-pid'))).toBe(false);
    expect(fs.existsSync(pidFile('empty-dir'))).toBe(false);
    expect(signals).toEqual([{ pid: BROWSER_PID, signal: 'SIGKILL' }]);
    expect(stats.killed).toBe(1);
    expect(fs.existsSync(pidFile('zz-after'))).toBe(false);
  });

  it('PB-09: pid 目录不存在 → 返回全 0，不抛错', async () => {
    expect(fs.existsSync(pidDir)).toBe(false);
    await expect(runCleanup()).resolves.toEqual({ killed: 0, skipped: 0, removed: 0 });
    expect(signals).toEqual([]);
  });

  it('PB-10: ownerPid === process.pid → 跳过（同进程内 restart 的场景）', async () => {
    const userDataDir = path.join(userDataRoot, '7', 'sessions', 'sess-self');
    processes.set(BROWSER_PID, `/opt/chrome --user-data-dir=${userDataDir}`);
    writeRecord('sess-self', { pid: BROWSER_PID, ownerPid: process.pid, userDataDir, recordedAt: Date.now() });

    // owner 的探测用默认实现（process.kill(pid, 0) 对自己只探测不发信号），其余保持假实现
    const defaultProbe = await import('../../../machine/browser-pid-registry.js').then((m) => m.defaultProcessProbe);
    const stats = await cleanupOrphanBrowsers({
      probe: { ...probe, isProcessAlive: defaultProbe.isProcessAlive },
      exitTimeoutMs: 0,
    });

    expect(stats).toEqual({ killed: 0, skipped: 0, removed: 0 });
    expect(signals).toEqual([]);
    expect(fs.existsSync(pidFile('sess-self'))).toBe(true);
  });

  it('PB-11: SIGKILL 后进程没退出 → 打 warn，仍计入并删文件', async () => {
    const { logger } = await import('@shared/utils/logger.js');
    const userDataDir = path.join(userDataRoot, '7', 'sessions', 'sess-stuck');
    processes.set(BROWSER_PID, `/opt/chrome --user-data-dir=${userDataDir}`);
    writeRecord('sess-stuck', { pid: BROWSER_PID, ownerPid: DEAD_OWNER, userDataDir, recordedAt: Date.now() });
    const stubborn = {
      killProcess: (pid: number) => {
        signals.push({ pid, signal: 'SIGKILL' });
      },
    };

    const stats = await runCleanup(stubborn);

    expect(signals).toEqual([{ pid: BROWSER_PID, signal: 'SIGKILL' }]);
    expect(stats.killed).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('未在'));
    expect(fs.existsSync(pidFile('sess-stuck'))).toBe(false);
  });

  it('PB-12: 文件名不符合 sessionId 格式的条目不被读取', async () => {
    const strays = [path.join(pidDir, 'notes.txt'), path.join(pidDir, 'has space.json')];
    fs.mkdirSync(pidDir, { recursive: true });
    for (const stray of strays) {
      fs.writeFileSync(stray, JSON.stringify({ pid: BROWSER_PID, ownerPid: DEAD_OWNER, userDataDir: userDataRoot }));
    }

    const stats = await runCleanup();

    expect(stats).toEqual({ killed: 0, skipped: 0, removed: 0 });
    expect(signals).toEqual([]);
    for (const stray of strays) {
      expect(fs.existsSync(stray)).toBe(true);
    }
  });
});
