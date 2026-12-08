/**
 * 机器端：共享会话关闭时的缓存清理分支（B-09，browser-lifecycle.performCloseBrowser）。
 *
 * 该用户最后一个共享会话关闭 → 清缓存清单（Default/Cache、Default/Code Cache、Default/GPUCache、
 * 根目录 BrowserMetrics*.pma），登录状态保留；还有共享会话 / 开关关闭时不触发。
 * 浏览器启动依赖全部 mock；process.kill 被 spy 掉；storage-usage.service 走真实实现 + 真实文件系统。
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

const mockEnv = vi.hoisted(() => ({ SHARED_CLEANUP_ON_CLOSE: 'true' as string | undefined }));

vi.mock('../../../machine/config.js', () => ({
  CONFIG: mockConfig.CONFIG,
  machineEnv: mockEnv,
  default: mockConfig.CONFIG,
}));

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

import { closeBrowser, type LifecycleState } from '../../../machine/browser-lifecycle.js';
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

/** 造一个共享会话（userDataDir 就是该用户的共享目录，与线上 calculateUserDataDir 的推导一致） */
function addSharedSession(sessionId: string, userId: number): string {
  const userDataDir = path.join(mockUserDataRoot.root, String(userId), 'shared');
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
    userId,
    sessionId,
    sharedUserData: true,
    userDataDir,
  } as SessionInfo);
  // 与线上 launchBrowser 相同：启动时登记共享浏览器
  state.userSharedBrowsers.set(userId, sessionId);
  return userDataDir;
}

/** 在共享目录里放上缓存清单内、外的文件 */
function seedSharedDir(sharedDir: string): void {
  const write = (p: string, bytes = 10) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, Buffer.alloc(bytes, 1));
  };
  write(path.join(sharedDir, 'Default', 'Cache', 'f_000001'), 100);
  write(path.join(sharedDir, 'Default', 'Code Cache', 'js', 'x.bin'), 50);
  write(path.join(sharedDir, 'Default', 'GPUCache', 'data_0'), 30);
  write(path.join(sharedDir, 'BrowserMetrics-abc.pma'), 10);
  // 登录状态：清单外，必须保留
  write(path.join(sharedDir, 'Default', 'Cookies'), 20);
  write(path.join(sharedDir, 'Default', 'Local Storage', 'leveldb', '000003.log'), 40);
  write(path.join(sharedDir, 'Default', 'History'), 60);
  // 组件副本：清单外，必须保留
  write(path.join(sharedDir, 'GrShaderCache', 'shader.bin'), 70);
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-shared-close-'));
  mockConfig.CONFIG.dataDir = path.join(tmpRoot, 'data');
  mockUserDataRoot.root = path.join(tmpRoot, 'data', 'user-data');
  mockEnv.SHARED_CLEANUP_ON_CLOSE = 'true';

  killCalls = [];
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

describe('共享会话关闭时的缓存清理（验收第 6 条）', () => {
  it('该用户最后一个共享会话关闭 → 清单内四类被删，Cookie / Local Storage / History / 组件副本保留', async () => {
    const sharedDir = addSharedSession('sess-shared-1', 5);
    seedSharedDir(sharedDir);

    await expect(closeBrowser(state, 'sess-shared-1')).resolves.toBe(true);

    // 清单内的被删
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cache'))).toBe(false);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Code Cache'))).toBe(false);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'GPUCache'))).toBe(false);
    expect(fs.existsSync(path.join(sharedDir, 'BrowserMetrics-abc.pma'))).toBe(false);
    // 登录状态与组件副本保留（目录整棵都在）
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cookies'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Local Storage', 'leveldb', '000003.log'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'History'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'GrShaderCache', 'shader.bin'))).toBe(true);
  });

  it('同一用户还有共享会话登记时不触发（清单内外都不删）', async () => {
    const sharedDir = addSharedSession('sess-shared-2', 6);
    seedSharedDir(sharedDir);
    // 模拟「还有另一个共享会话」：登记表里留着这个用户
    state.userSharedBrowsers.set(6, 'sess-another');

    await expect(closeBrowser(state, 'sess-shared-2')).resolves.toBe(true);

    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cache'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cookies'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'BrowserMetrics-abc.pma'))).toBe(true);
  });

  it('SHARED_CLEANUP_ON_CLOSE=false 时整个分支不触发', async () => {
    mockEnv.SHARED_CLEANUP_ON_CLOSE = 'false';
    const sharedDir = addSharedSession('sess-shared-3', 7);
    seedSharedDir(sharedDir);

    await expect(closeBrowser(state, 'sess-shared-3')).resolves.toBe(true);

    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cache'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cookies'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'BrowserMetrics-abc.pma'))).toBe(true);
  });

  it('独立会话的关闭行为不变：整目录删除、不触发缓存清理', async () => {
    const sessionId = 'sess-solo';
    const userDataDir = path.join(mockUserDataRoot.root, '8', 'sessions', sessionId);
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(path.join(userDataDir, 'Cookies'), 'x');
    state.sessions.set(sessionId, {
      port: 9333,
      browser: fakeBrowser as unknown as SessionInfo['browser'],
      path: '/devtools/browser/abc',
      lastActivity: Date.now(),
      startTime: Date.now() - 1000,
      wsEndpoint: 'ws://127.0.0.1:9333/devtools/browser/abc',
      config: {},
      fingerprint: undefined,
      userId: 8,
      sessionId,
      sharedUserData: false,
      userDataDir,
    } as SessionInfo);

    await expect(closeBrowser(state, sessionId)).resolves.toBe(true);
    // 独立会话的目录整棵删掉（现状行为）
    expect(fs.existsSync(userDataDir)).toBe(false);
  });
});
