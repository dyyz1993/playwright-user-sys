/**
 * 机器端存储统计与清理（B-09 storage-usage.service）—— 真实文件系统样本。
 *
 * 覆盖专属验收第 1 / 4 / 6 条的核心：
 * - ReportUserStorageUsage 的口径（与 du 一致、sessions_count、兼容布局、shared_last_modified_ms）
 * - CleanupUserData（跳过活跃用户、兼容布局不删、路径安全拒绝、过期判定按「最新一个文件的修改时间」）
 * - 共享缓存清理清单（清单外一个都不删、失败只记日志目录保留）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockEnv = vi.hoisted(() => ({
  SHARED_CLEANUP_ON_CLOSE: 'true',
  ORPHAN_USERDATA_MAX_AGE_HOURS: 6,
  SHARED_CLEANUP_AGE_DAYS: 30,
  USER_DATA_DIR: undefined as string | undefined,
}));

const mockUserDataRoot = vi.hoisted(() => ({ root: '' }));

vi.mock('../../../machine/config.js', () => ({
  CONFIG: { dataDir: '/data/playwright', tempDir: '/data/playwright/temp' },
  machineEnv: mockEnv,
  machineEnvSchema: {},
  parseMachineEnv: vi.fn(),
  default: { dataDir: '/data/playwright', tempDir: '/data/playwright/temp' },
}));

vi.mock('../../../machine/browser-utils.js', () => ({
  getUserDataRoot: () => mockUserDataRoot.root,
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import fsPromises from 'fs/promises';
import {
  reportUserStorageUsage,
  cleanupUserData,
  cleanupExpiredSharedDirs,
  cleanupSharedProfileCaches,
  maybeCleanupSharedCachesOnClose,
  resolveUserDirInsideRoot,
  SHARED_CACHE_CLEANUP_SUBDIRS,
} from '../../../machine/services/storage-usage.service.js';
import type { UserStorageReport } from '../../../machine/services/storage-usage.service.js';
import { getUserDataRoot } from '../../../machine/browser-utils.js';
import { logger } from '@shared/utils/logger.js';

let tmpRoot: string;

/** 写一个内容为指定字节数的文件，可选地把 mtime 设到指定时间 */
function writeFile(filePath: string, bytes: number, mtimeMs?: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(bytes, 1));
  if (mtimeMs !== undefined) {
    fs.utimesSync(filePath, mtimeMs / 1000, mtimeMs / 1000);
  }
}

/** 目录本身 mtime 很旧、里面文件很新的样本（过期判定加固的验证样本） */
function writeOldDirNewFile(dirPath: string, fileBytes: number, oldMs: number, newMs: number): void {
  fs.mkdirSync(dirPath, { recursive: true });
  fs.utimesSync(dirPath, oldMs / 1000, oldMs / 1000);
  writeFile(path.join(dirPath, 'recent.bin'), fileBytes, newMs);
}

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-storage-usage-'));
  mockUserDataRoot.root = tmpRoot;
  mockEnv.SHARED_CLEANUP_ON_CLOSE = 'true';
  mockEnv.SHARED_CLEANUP_AGE_DAYS = 30;
  mockEnv.ORPHAN_USERDATA_MAX_AGE_HOURS = 6;
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('reportUserStorageUsage —— 统计口径（验收第 1 条）', () => {
  it('每用户大小与逐文件求和（du）一致，sessions_count 等于 sessions/ 下目录个数', async () => {
    // 用户 7：sessions/s1（两个文件、含多级子目录 200）+ sessions/s2（50）+ shared（300）
    writeFile(path.join(tmpRoot, '7', 'sessions', 's1', 'a.bin'), 100);
    writeFile(path.join(tmpRoot, '7', 'sessions', 's1', 'sub', 'b.bin'), 200);
    writeFile(path.join(tmpRoot, '7', 'sessions', 's2', 'c.bin'), 50);
    writeFile(path.join(tmpRoot, '7', 'shared', 'Default', 'Cache', 'd.bin'), 300);

    const report = await reportUserStorageUsage();

    expect(report.users).toHaveLength(1);
    const user7 = report.users[0];
    expect(user7.userId).toBe(7);
    expect(user7.sessionsSize).toBe(350);
    expect(user7.sharedSize).toBe(300);
    expect(user7.sessionsCount).toBe(2);
    expect(report.totalUsers).toBe(1);
    // 根目录合计 = 用户目录合计
    expect(report.totalUserDataSize).toBe(650);
  });

  it('兼容布局 <root>/sessions/<sessionId> 不计入任何用户，只进系统合计', async () => {
    writeFile(path.join(tmpRoot, '7', 'sessions', 's1', 'a.bin'), 100);
    writeFile(path.join(tmpRoot, 'sessions', 'legacy-sid', 'b.bin'), 400);

    const report = await reportUserStorageUsage();

    expect(report.users.map((u) => u.userId)).toEqual([7]);
    expect(report.users[0].sessionsSize).toBe(100);
    expect(report.totalUserDataSize).toBe(500);
    expect(report.totalUsers).toBe(1);
  });

  it('shared_last_modified_ms 是共享目录里最新一个文件的 mtime（目录 mtime 很旧也要取新文件的时间）', async () => {
    const oldMs = now - 40 * DAY;
    const newMs = now - 5 * 60 * 1000;
    // 目录 mtime 40 天前，里面的文件 5 分钟前
    writeOldDirNewFile(path.join(tmpRoot, '8', 'shared', 'Default', 'Cache'), 10, oldMs, newMs);

    const report = await reportUserStorageUsage();

    const user8 = report.users.find((u) => u.userId === 8);
    expect(user8).toBeDefined();
    // 返回值必须是新文件的时间（误差 1 秒），不是目录自己的 mtime
    expect(Math.abs(user8!.sharedLastModifiedMs - newMs)).toBeLessThan(1000);
    expect(user8!.sharedLastModifiedMs).toBeGreaterThan(oldMs + 10 * DAY);
  });

  it('没有共享目录的用户 shared_last_modified_ms 为 0；根目录不存在时全为 0 且不抛错', async () => {
    writeFile(path.join(tmpRoot, '9', 'sessions', 's1', 'a.bin'), 10);
    const report = await reportUserStorageUsage();
    expect(report.users[0].sharedLastModifiedMs).toBe(0);

    fs.rmSync(tmpRoot, { recursive: true, force: true });
    const empty = await reportUserStorageUsage();
    expect(empty.users).toEqual([]);
    expect(empty.totalUserDataSize).toBe(0);
  });
});

describe('cleanupUserData —— 清理口径（验收第 4 条）', () => {
  it('type=sessions：有进行中会话的用户整户跳过并回传，其它用户的会话目录被删、共享目录不动', async () => {
    writeFile(path.join(tmpRoot, '7', 'sessions', 's1', 'a.bin'), 100);
    writeFile(path.join(tmpRoot, '7', 'shared', 'Cookies'), 10);
    writeFile(path.join(tmpRoot, '8', 'sessions', 's2', 'b.bin'), 200);
    writeFile(path.join(tmpRoot, '8', 'shared', 'Cookies'), 10);

    const active = new Set([path.join(tmpRoot, '7', 'sessions', 's1')]);
    const result = await cleanupUserData({ userIds: [7, 8], type: 'sessions', activeSessionDirs: active });

    expect(result.skippedUserIds).toEqual([7]);
    // 用户 8 的会话目录被删
    expect(fs.existsSync(path.join(tmpRoot, '8', 'sessions'))).toBe(false);
    // 用户 8 的共享目录不动；被跳过的用户 7 什么都不删
    expect(fs.existsSync(path.join(tmpRoot, '8', 'shared'))).toBe(true);
    expect(fs.existsSync(path.join(tmpRoot, '7', 'sessions', 's1'))).toBe(true);
    expect(fs.existsSync(path.join(tmpRoot, '7', 'shared'))).toBe(true);
    expect(result.freedSpace).toBe(200);
  });

  it('type=all：活跃的是共享会话目录时同样整户跳过', async () => {
    writeFile(path.join(tmpRoot, '9', 'sessions', 's1', 'a.bin'), 100);
    writeFile(path.join(tmpRoot, '9', 'shared', 'Cookies'), 10);

    const active = new Set([path.join(tmpRoot, '9', 'shared')]);
    const result = await cleanupUserData({ userIds: [9], type: 'all', activeSessionDirs: active });

    expect(result.skippedUserIds).toEqual([9]);
    expect(fs.existsSync(path.join(tmpRoot, '9', 'sessions', 's1'))).toBe(true);
    expect(fs.existsSync(path.join(tmpRoot, '9', 'shared'))).toBe(true);
  });

  it('兼容布局 <root>/sessions/<sessionId> 的目录不删（它只由孤儿清理按保留时间处理）', async () => {
    writeFile(path.join(tmpRoot, 'sessions', 'legacy-sid', 'a.bin'), 100);
    writeFile(path.join(tmpRoot, '8', 'sessions', 's2', 'b.bin'), 200);

    const result = await cleanupUserData({ userIds: [8], type: 'sessions' });

    expect(fs.existsSync(path.join(tmpRoot, 'sessions', 'legacy-sid'))).toBe(true);
    expect(result.deletedCount).toBe(1);
  });

  it('路径安全：推导出根目录之外的目录被拒绝并留日志（验收第 4 条）', async () => {
    // 服务层的守卫函数：越界路径返回 null（走 RPC 的 user_ids 已被 schema 卡成正整数，
    // 这里直接驱动守卫函数本身验证「越界即拒」；handler 对穿越字符串回 INVALID_ARGUMENT 见 storage-rpc.test）
    expect(resolveUserDirInsideRoot(tmpRoot, 7)).toBe(path.join(tmpRoot, '7'));
    expect(resolveUserDirInsideRoot(tmpRoot, '../evil')).toBeNull();
    expect(resolveUserDirInsideRoot(tmpRoot, '..')).toBeNull();

    const { logger } = await import('@shared/utils/logger.js');
    vi.mocked(logger.warn).mockClear();

    // 正常用户仍然执行，且不产生拒绝日志
    const result = await cleanupUserData({ userIds: [7], type: 'sessions' });
    expect(result.details).toHaveLength(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('删除失败只记日志，不影响其它用户', async () => {
    writeFile(path.join(tmpRoot, '7', 'sessions', 's1', 'a.bin'), 100);
    writeFile(path.join(tmpRoot, '8', 'sessions', 's2', 'b.bin'), 200);

    const rmSpy = vi.spyOn(fsPromises, 'rm');
    // 第一次 rm（用户 7 的 sessions 目录）失败
    rmSpy.mockImplementationOnce(async () => {
      throw new Error('EBUSY: mock failure');
    });

    const result = await cleanupUserData({ userIds: [7, 8], type: 'sessions' });

    // 用户 7 失败（目录保留、不计释放），用户 8 照常清理
    expect(fs.existsSync(path.join(tmpRoot, '7', 'sessions', 's1'))).toBe(true);
    expect(fs.existsSync(path.join(tmpRoot, '8', 'sessions'))).toBe(false);
    expect(result.freedSpace).toBe(200);
    expect(result.details.find((d) => d.userId === 7)?.deleted).toBe(false);
    expect(result.details.find((d) => d.userId === 8)?.deleted).toBe(true);
    const { logger } = await import('@shared/utils/logger.js');
    expect(logger.warn).toHaveBeenCalled();
    rmSpy.mockRestore();
  });

  it('userIds 不传时清根目录下所有用户', async () => {
    writeFile(path.join(tmpRoot, '11', 'sessions', 's1', 'a.bin'), 10);
    writeFile(path.join(tmpRoot, '12', 'sessions', 's2', 'b.bin'), 20);

    const result = await cleanupUserData({ type: 'sessions' });

    expect(fs.existsSync(path.join(tmpRoot, '11', 'sessions'))).toBe(false);
    expect(fs.existsSync(path.join(tmpRoot, '12', 'sessions'))).toBe(false);
    expect(result.details.map((d) => d.userId).sort()).toEqual([11, 12]);
  });
});

describe('过期共享目录判定（验收第 5 条，按「最新一个文件的修改时间」）', () => {
  it('目录 mtime 很旧、里面文件很新 → 不算过期，不删', async () => {
    const oldMs = now - 40 * DAY;
    const newMs = now - 5 * DAY;
    writeOldDirNewFile(path.join(tmpRoot, '7', 'shared'), 100, oldMs, newMs);

    const result = await cleanupUserData({ userIds: [7], type: 'shared', olderThanDays: 30 });

    expect(fs.existsSync(path.join(tmpRoot, '7', 'shared'))).toBe(true);
    expect(result.deletedCount).toBe(0);
  });

  it('最新文件也早于 N 天前 → 删除并回传释放空间', async () => {
    writeFile(path.join(tmpRoot, '7', 'shared', 'Default', 'Cache', 'a.bin'), 100, now - 40 * DAY);
    writeFile(path.join(tmpRoot, '8', 'shared', 'b.bin'), 200, now - 5 * DAY);

    const result = await cleanupUserData({ userIds: [7, 8], type: 'shared', olderThanDays: 30 });

    expect(fs.existsSync(path.join(tmpRoot, '7', 'shared'))).toBe(false);
    expect(fs.existsSync(path.join(tmpRoot, '8', 'shared'))).toBe(true);
    expect(result.deletedCount).toBe(1);
    expect(result.freedSpace).toBe(100);
    expect(result.details.find((d) => d.userId === 7)?.freedSpace).toBe(100);
    expect(result.details.find((d) => d.userId === 8)?.freedSpace).toBe(0);
  });

  it('cleanupExpiredSharedDirs：天数缺省读 SHARED_CLEANUP_AGE_DAYS（可把环境变量设小验证）', async () => {
    mockEnv.SHARED_CLEANUP_AGE_DAYS = 7;
    writeFile(path.join(tmpRoot, '7', 'shared', 'a.bin'), 10, now - 8 * DAY);
    writeFile(path.join(tmpRoot, '8', 'shared', 'b.bin'), 20, now - 5 * DAY);

    const result = await cleanupExpiredSharedDirs();

    expect(fs.existsSync(path.join(tmpRoot, '7', 'shared'))).toBe(false);
    expect(fs.existsSync(path.join(tmpRoot, '8', 'shared'))).toBe(true);
    expect(result.deletedCount).toBe(1);
  });

  it('正被活跃会话使用的共享目录即使过期也不删', async () => {
    writeFile(path.join(tmpRoot, '7', 'shared', 'a.bin'), 10, now - 40 * DAY);
    const active = new Set([path.join(tmpRoot, '7', 'shared')]);

    const result = await cleanupExpiredSharedDirs(active, 30);

    expect(fs.existsSync(path.join(tmpRoot, '7', 'shared'))).toBe(true);
    expect(result.deletedCount).toBe(0);
  });
});

describe('共享缓存清理清单（验收第 6 条：清单外一个都不删）', () => {
  function buildSharedDir(): string {
    const sharedDir = path.join(tmpRoot, '5', 'shared');
    // 清单内四类
    writeFile(path.join(sharedDir, 'Default', 'Cache', 'Cache_Data', 'f_000001'), 100);
    writeFile(path.join(sharedDir, 'Default', 'Code Cache', 'js', 'x.bin'), 50);
    writeFile(path.join(sharedDir, 'Default', 'GPUCache', 'data_0'), 30);
    writeFile(path.join(sharedDir, 'BrowserMetrics-abc123.pma'), 10);
    // 清单外：登录状态与站点数据
    writeFile(path.join(sharedDir, 'Default', 'Cookies'), 20);
    writeFile(path.join(sharedDir, 'Default', 'Local Storage', 'leveldb', '000003.log'), 40);
    writeFile(path.join(sharedDir, 'Default', 'IndexedDB', 'https_example.x.indexeddb.leveldb', '000004.log'), 40);
    writeFile(path.join(sharedDir, 'Default', 'History'), 60);
    writeFile(path.join(sharedDir, 'Default', 'Service Worker', 'CacheStorage', '000005.log'), 40);
    writeFile(path.join(sharedDir, 'Default', 'Preferences'), 5);
    // 清单外：Chrome 组件副本（约一半的体积，删了要联网重下）
    writeFile(path.join(sharedDir, 'Default', 'Extensions', 'ext-id', 'manifest.json'), 8);
    writeFile(path.join(sharedDir, 'GrShaderCache', 'shader.bin'), 70);
    writeFile(path.join(sharedDir, 'SharedDictionary', 'dict.bin'), 70);
    return sharedDir;
  }

  it('清单内四类被删，Default/ 下其余一切与组件副本原样保留', async () => {
    const sharedDir = buildSharedDir();

    await cleanupSharedProfileCaches(sharedDir);

    // 清单内的被删
    for (const subDir of SHARED_CACHE_CLEANUP_SUBDIRS) {
      expect(fs.existsSync(path.join(sharedDir, subDir)), `${subDir} 应被删除`).toBe(false);
    }
    expect(fs.existsSync(path.join(sharedDir, 'BrowserMetrics-abc123.pma'))).toBe(false);
    // 清单外的一个都不删（逐项断言）
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cookies'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Local Storage', 'leveldb', '000003.log'))).toBe(true);
    expect(
      fs.existsSync(path.join(sharedDir, 'Default', 'IndexedDB', 'https_example.x.indexeddb.leveldb', '000004.log'))
    ).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'History'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Service Worker', 'CacheStorage', '000005.log'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Preferences'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Extensions', 'ext-id', 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'GrShaderCache', 'shader.bin'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'SharedDictionary', 'dict.bin'))).toBe(true);
  });

  it('SHARED_CLEANUP_ON_CLOSE=false 时整个清理不触发', async () => {
    mockEnv.SHARED_CLEANUP_ON_CLOSE = 'false';
    const sharedDir = buildSharedDir();

    await maybeCleanupSharedCachesOnClose(sharedDir, 'sess-1');

    // 什么都没删
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cache'))).toBe(true);
    expect(fs.existsSync(path.join(sharedDir, 'BrowserMetrics-abc123.pma'))).toBe(true);
  });

  it('SHARED_CLEANUP_ON_CLOSE 开启（默认）时触发', async () => {
    const sharedDir = buildSharedDir();

    await maybeCleanupSharedCachesOnClose(sharedDir, 'sess-1');

    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cache'))).toBe(false);
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cookies'))).toBe(true);
  });

  it('清理失败只记日志、目录保留', async () => {
    const sharedDir = buildSharedDir();
    const rmSpy = vi.spyOn(fsPromises, 'rm').mockRejectedValue(new Error('EBUSY: mock failure'));

    await expect(maybeCleanupSharedCachesOnClose(sharedDir, 'sess-1')).resolves.toBeUndefined();

    // rm 全部失败：目录原样保留
    expect(fs.existsSync(path.join(sharedDir, 'Default', 'Cache'))).toBe(true);
    const { logger } = await import('@shared/utils/logger.js');
    expect(logger.warn).toHaveBeenCalled();
    rmSpy.mockRestore();
  });

  it('共享目录还不存在时不抛错', async () => {
    await expect(cleanupSharedProfileCaches(path.join(tmpRoot, '404', 'shared'))).resolves.toBeUndefined();
  });
});

// ======================================================================
// 回归守卫（专属验收第 1 条）：参照实现 = HEAD 版本的串行实现原样拷贝（只有函数名
// 加了 Ref 后缀、fs 引用换成测试文件里的 fsPromises）。新实现（一遍扫完 + 受限并发）
// 在同一棵目录树上必须逐项返回同样的数字。本用例在旧代码上本来就是绿的，它是回归守卫。
// ======================================================================

/** HEAD 版 getDirectorySize（对每个文件串行 stat），原样拷贝 */
async function getDirectorySizeRef(dirPath: string): Promise<number> {
  let entries;
  try {
    entries = await fsPromises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }

  let total = 0;
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await getDirectorySizeRef(fullPath);
    } else if (entry.isFile()) {
      try {
        const stats = await fsPromises.stat(fullPath);
        total += stats.size;
      } catch (error: unknown) {
        // 文件可能在扫描过程中被删掉，跳过
        logger.warn(`统计文件大小失败 ${fullPath}: ${error}`);
      }
    }
  }
  return total;
}

/** HEAD 版 getNewestFileMtimeMs（串行），原样拷贝 */
async function getNewestFileMtimeMsRef(dirPath: string): Promise<number> {
  let entries;
  try {
    entries = await fsPromises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }

  let newest = 0;
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, await getNewestFileMtimeMsRef(fullPath));
    } else if (entry.isFile()) {
      try {
        const stats = await fsPromises.stat(fullPath);
        newest = Math.max(newest, stats.mtimeMs);
      } catch {
        // 文件可能在扫描过程中被删掉，跳过
      }
    }
  }
  return newest;
}

/** HEAD 版 countSessionDirs，原样拷贝 */
async function countSessionDirsRef(sessionsDir: string): Promise<number> {
  try {
    const entries = await fsPromises.readdir(sessionsDir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).length;
  } catch {
    return 0;
  }
}

/** HEAD 版 reportUserStorageUsage（串行），原样拷贝 */
async function reportUserStorageUsageRef(): Promise<UserStorageReport> {
  const root = getUserDataRoot();
  const users: UserStorageReport['users'] = [];
  let totalUsers = 0;

  let entries;
  try {
    entries = await fsPromises.readdir(root, { withFileTypes: true });
  } catch {
    // 根目录还不存在（还没有任何会话跑过）：全是 0，不是错误
    return { users: [], totalUserDataSize: 0, totalUsers: 0 };
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    // 兼容布局 <root>/sessions/<sessionId>：不属于任何用户，只计入系统合计
    if (entry.name === 'sessions') continue;
    const userId = Number.parseInt(entry.name, 10);
    if (!Number.isFinite(userId)) continue;
    totalUsers++;

    const userDir = path.join(root, entry.name);
    const sessionsDir = path.join(userDir, 'sessions');
    const sharedDir = path.join(userDir, 'shared');
    const [sessionsSize, sharedSize, sessionsCount, sharedLastModifiedMs] = await Promise.all([
      getDirectorySizeRef(sessionsDir),
      getDirectorySizeRef(sharedDir),
      countSessionDirsRef(sessionsDir),
      getNewestFileMtimeMsRef(sharedDir),
    ]);

    users.push({ userId, sessionsSize, sharedSize, sessionsCount, sharedLastModifiedMs });
  }

  users.sort((a, b) => a.userId - b.userId);
  const totalUserDataSize = await getDirectorySizeRef(root);
  return { users, totalUserDataSize, totalUsers };
}

describe('reportUserStorageUsage —— 新旧实现数字一致（回归守卫，验收第 1 条）', () => {
  /** 造一棵覆盖所有口径分支的目录树：两个用户、多级子目录、兼容布局、非数字目录、根文件，文件数超过并发上限 */
  function buildMixedTree(): void {
    const oldMs = now - 40 * DAY;
    const recentMs = now - 5 * 60 * 1000;

    // 用户 101：sessions/ 下 3 个会话目录（s1 带多级子目录和 40 个文件，超过并发上限 32）
    for (let i = 0; i < 40; i++) {
      writeFile(path.join(tmpRoot, '101', 'sessions', 's1', 'sub1', 'sub2', `f${i}.bin`), 10 + i);
    }
    writeFile(path.join(tmpRoot, '101', 'sessions', 's2', 'a.bin'), 111);
    writeFile(path.join(tmpRoot, '101', 'sessions', 's3', 'nested', 'b.bin'), 222);
    // shared/：「目录修改时间很旧、文件很新」的样本
    writeOldDirNewFile(path.join(tmpRoot, '101', 'shared', 'Default', 'Cache'), 300, oldMs, recentMs);
    writeFile(path.join(tmpRoot, '101', 'shared', 'Cookies'), 20, recentMs);
    // 用户目录下多一个别的子目录和一个文件
    writeFile(path.join(tmpRoot, '101', 'notes', 'memo.bin'), 500);
    writeFile(path.join(tmpRoot, '101', 'note.txt'), 7);

    // 用户 202：小一点的树
    writeFile(path.join(tmpRoot, '202', 'sessions', 's1', 'c.bin'), 333);
    writeFile(path.join(tmpRoot, '202', 'shared', 'd.bin'), 444, now - 2 * DAY);

    // 根目录：名字不是数字的目录、一个文件、兼容布局 sessions/<id>
    writeFile(path.join(tmpRoot, 'not-a-user', 'e.bin'), 555);
    writeFile(path.join(tmpRoot, 'readme.txt'), 66);
    writeFile(path.join(tmpRoot, 'sessions', 'legacy-sid', 'g.bin'), 777);
  }

  it('同一棵目录树上与 HEAD 串行实现逐项相等（每用户四项 + totalUserDataSize + totalUsers）', async () => {
    const oldMs = now - 40 * DAY;
    buildMixedTree();

    const reference = await reportUserStorageUsageRef();
    const actual = await reportUserStorageUsage();

    expect(actual).toEqual(reference);
    // 关键字段单独列出，失败时更好定位（toEqual 全等已覆盖，这里是可读性兜底）
    expect(actual.totalUsers).toBe(2);
    expect(actual.users.map((user) => user.userId)).toEqual([101, 202]);
    expect(actual.users[0].sessionsCount).toBe(3);
    // s1 的 40 个文件是 10+i 字节（10..49，合计 1180）+ s2 111 + s3 222
    expect(actual.users[0].sessionsSize).toBe(1180 + 111 + 222);
    expect(actual.users[0].sharedLastModifiedMs).toBeGreaterThan(oldMs + 10 * DAY);
    expect(actual.totalUserDataSize).toBe(
      actual.users[0].sessionsSize +
        actual.users[0].sharedSize +
        500 +
        7 +
        actual.users[1].sessionsSize +
        actual.users[1].sharedSize +
        555 +
        66 +
        777
    );
  });
});
