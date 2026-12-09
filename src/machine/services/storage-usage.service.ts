import fs from 'fs/promises';
import path from 'path';
import type { Dirent } from 'fs';
import { logger } from '@shared/utils/logger.js';
import { machineEnv } from '../config.js';
import { getUserDataRoot } from '../browser-utils.js';
import { resolvePathInsideRoots } from '../grpc/launch-request.schema.js';

/**
 * 机器端的存储统计与清理（B-09）。
 *
 * 浏览器 profile 实际落在本机的用户数据根目录（getUserDataRoot()）下：
 * - 标准布局 <root>/<userId>/sessions/<sessionId> 与 <root>/<userId>/shared
 * - 兼容布局 <root>/sessions/<sessionId>（没有 userId，只由每小时的孤儿清理按保留时间处理）
 *
 * 管理端通过 ReportUserStorageUsage / CleanupUserData 两个 RPC 拉统计、下清理；
 * 每天一次的过期共享目录清理也由这里提供实现（挂在本机 app.ts 的每小时定时任务框架里）。
 */

/** 单个用户的磁盘占用 */
export interface UserStorageUsageEntry {
  userId: number;
  sessionsSize: number;
  sharedSize: number;
  /** sessions/ 下实际存在的会话目录个数（进行中的和崩溃残留的都算） */
  sessionsCount: number;
  /** 共享目录里最新一个文件的修改时间（Unix 毫秒）；没有共享目录时为 0 */
  sharedLastModifiedMs: number;
}

export interface UserStorageReport {
  users: UserStorageUsageEntry[];
  /** 整个用户数据根目录的字节数（含不计入任何用户的兼容布局） */
  totalUserDataSize: number;
  /** 根目录下的用户目录数（数字目录名） */
  totalUsers: number;
}

export interface CleanupUserDetailResult {
  userId: number;
  /** 该用户本次释放的字节数（没删到东西为 0） */
  freedSpace: number;
  /** 该用户是否删到了东西 */
  deleted: boolean;
}

export interface CleanupUserDataResult {
  freedSpace: number;
  deletedCount: number;
  /** 有进行中会话被整户跳过的用户（type 含 sessions 时才可能出现） */
  skippedUserIds: number[];
  /** 按用户的释放明细（管理端清理接口的 details[] 用） */
  details: CleanupUserDetailResult[];
}

export type CleanupType = 'sessions' | 'shared' | 'all';

/**
 * 共享会话结束时清理的缓存清单（显式数组）：Default/Cache、Default/Code Cache、Default/GPUCache
 * 和根目录的 BrowserMetrics*.pma。清单外的一个都不删——Cookie、Local Storage、IndexedDB、History、
 * Service Worker 和 Chrome 组件副本全部保留（删了登录状态会丢 / 组件要联网重新下载）。
 */
export const SHARED_CACHE_CLEANUP_SUBDIRS: readonly string[] = [
  'Default/Cache',
  'Default/Code Cache',
  'Default/GPUCache',
];
export const SHARED_CACHE_CLEANUP_ROOT_FILE_PATTERN = /^BrowserMetrics.*\.pma$/;

/** 共享目录清理开关：默认开启，显式 false 关闭（SHARED_CLEANUP_ON_CLOSE） */
export function isSharedCacheCleanupEnabled(): boolean {
  return machineEnv.SHARED_CLEANUP_ON_CLOSE !== 'false';
}

/** 过期共享目录的天数阈值（SHARED_CLEANUP_AGE_DAYS，不设 30） */
export function sharedCleanupAgeDays(): number {
  return machineEnv.SHARED_CLEANUP_AGE_DAYS;
}

/** 孤儿会话目录保留小时数（ORPHAN_USERDATA_MAX_AGE_HOURS，不设 6） */
export function orphanUserDataMaxAgeHours(): number {
  return machineEnv.ORPHAN_USERDATA_MAX_AGE_HOURS;
}

/**
 * 存储扫描的并发上限：一次扫描里同时在途的 fs 操作数（文件 stat 与目录遍历共用同一个信号量）。
 * 大目录有几万个条目，一次性全发出去会同时占几万个文件句柄；全部串行又太慢（几万个文件要 10 秒以上，
 * 管理端 30 秒就会超时）。几十个在途既把单次 stat 的耗时摊平，又不会把句柄数打满。
 * 递归子目录走的是同一个信号量，所以整体在途的操作数任何时刻都不超过这个上限。
 */
export const STORAGE_SCAN_MAX_CONCURRENT_STATS = 32;

/** 一次遍历同时收集的目录信息：总字节数、最新一个文件的修改时间、直接子目录数 */
interface DirectoryScanResult {
  size: number;
  newestMtimeMs: number;
  dirCount: number;
}

const EMPTY_SCAN: DirectoryScanResult = { size: 0, newestMtimeMs: 0, dirCount: 0 };

/** 计数信号量：限制同时在途的 fs 操作数（acquire → 操作 → release） */
class FsLimiter {
  private readonly limit: number;
  private active = 0;
  private waiters: Array<() => void> = [];

  constructor(limit: number) {
    this.limit = limit;
  }

  acquire(): Promise<void> | void {
    if (this.active < this.limit) {
      this.active++;
      return;
    }
    return new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  release(): void {
    const next = this.waiters.shift();
    if (next) {
      // 槽位直接移交给下一个等待者（active 不变，避免两个等待者同时持槽）
      next();
      return;
    }
    this.active--;
  }
}

/** 受限并发地 stat 一个文件；文件在扫描过程中被删掉时返回 null（跳过，不让统计失败） */
async function statFileLimited(fullPath: string, limiter: FsLimiter): Promise<DirectoryScanResult | null> {
  await limiter.acquire();
  try {
    const stats = await fs.stat(fullPath);
    return { size: stats.size, newestMtimeMs: stats.mtimeMs, dirCount: 0 };
  } catch (error: unknown) {
    logger.warn(`统计文件大小失败 ${fullPath}: ${error}`);
    return null;
  } finally {
    limiter.release();
  }
}

/**
 * 一次遍历目录树，同时得到总字节数、最新一个文件的修改时间和直接子目录数。
 * 只看文件的 mtime，不看目录本身——目录 mtime 只反映直接子项的增删，Chrome 在深层子目录
 * 写文件不动它，用它判过期会漏。目录不存在 / 不可访问返回全 0，不让统计失败；
 * 扫描过程中被删掉的文件跳过。所有 stat 与子目录遍历共用同一个 limiter：
 * 任何时刻整体在途的操作数不超过 STORAGE_SCAN_MAX_CONCURRENT_STATS。
 */
async function scanDirectoryTree(dirPath: string, limiter: FsLimiter): Promise<DirectoryScanResult> {
  await limiter.acquire();
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return EMPTY_SCAN;
  } finally {
    limiter.release();
  }

  const childTasks: Array<Promise<DirectoryScanResult | null>> = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      childTasks.push(scanDirectoryTree(fullPath, limiter));
    } else if (entry.isFile()) {
      childTasks.push(statFileLimited(fullPath, limiter));
    }
  }

  let size = 0;
  let newestMtimeMs = 0;
  if (childTasks.length > 0) {
    const results = await Promise.all(childTasks);
    for (const result of results) {
      if (!result) continue;
      size += result.size;
      if (result.newestMtimeMs > newestMtimeMs) newestMtimeMs = result.newestMtimeMs;
    }
  }
  return { size, newestMtimeMs, dirCount: entries.filter((entry) => entry.isDirectory()).length };
}

/**
 * 计算目录的总字节数（递归、受限并发）。目录不存在 / 不可访问返回 0，不让统计失败。
 * 清理路径在用（removeDirMeasured）：语义与旧串行版一致，不缓存。
 */
export async function getDirectorySize(dirPath: string): Promise<number> {
  return (await scanDirectoryTree(dirPath, new FsLimiter(STORAGE_SCAN_MAX_CONCURRENT_STATS))).size;
}

/**
 * 目录里最新一个文件的修改时间（递归取 mtime 最大值）。只看文件，不看目录本身——
 * 目录 mtime 只反映直接子项的增删，Chrome 在深层子目录写文件不动它，用它判过期会漏。
 * 目录不存在 / 没有文件返回 0。清理路径在用（过期判定）：语义与旧串行版一致，不缓存。
 */
export async function getNewestFileMtimeMs(dirPath: string): Promise<number> {
  return (await scanDirectoryTree(dirPath, new FsLimiter(STORAGE_SCAN_MAX_CONCURRENT_STATS))).newestMtimeMs;
}

/** 用户目录里一个条目的统计结果（折叠进用户的各字段或「其它占用」） */
type UserDirPartResult =
  | { part: 'sessions'; size: number; sessionDirCount: number }
  | { part: 'shared'; size: number; newestFileMtimeMs: number }
  | { part: 'other'; size: number }
  | null;

/** 扫描用户目录下的一个条目：sessions/（大小 + 会话目录数）、shared/（大小 + 最新文件 mtime）、其余条目的大小 */
async function scanUserDirEntry(userDir: string, entry: Dirent, limiter: FsLimiter): Promise<UserDirPartResult> {
  const fullPath = path.join(userDir, entry.name);
  if (entry.isDirectory() && entry.name === 'sessions') {
    const scan = await scanDirectoryTree(fullPath, limiter);
    return { part: 'sessions', size: scan.size, sessionDirCount: scan.dirCount };
  }
  if (entry.isDirectory() && entry.name === 'shared') {
    const scan = await scanDirectoryTree(fullPath, limiter);
    return { part: 'shared', size: scan.size, newestFileMtimeMs: scan.newestMtimeMs };
  }
  if (entry.isDirectory()) {
    const scan = await scanDirectoryTree(fullPath, limiter);
    return { part: 'other', size: scan.size };
  }
  if (entry.isFile()) {
    const stats = await statFileLimited(fullPath, limiter);
    return stats ? { part: 'other', size: stats.size } : null;
  }
  return null;
}

/**
 * 扫描一个用户目录：sessions/（大小 + 会话目录数）、shared/（大小 + 最新文件 mtime）、其余条目的大小。
 */
async function scanUserDirectory(
  userId: number,
  userDir: string,
  limiter: FsLimiter
): Promise<{ entry: UserStorageUsageEntry; userTotalSize: number }> {
  let entries;
  try {
    entries = await fs.readdir(userDir, { withFileTypes: true });
  } catch {
    // 用户目录不可读：全 0（与逐个子路径拿不到时的结果一致），不让统计失败
    const entry: UserStorageUsageEntry = {
      userId,
      sessionsSize: 0,
      sharedSize: 0,
      sessionsCount: 0,
      sharedLastModifiedMs: 0,
    };
    return { entry, userTotalSize: 0 };
  }

  const tasks: Array<Promise<UserDirPartResult>> = [];
  for (const entry of entries) {
    tasks.push(scanUserDirEntry(userDir, entry, limiter));
  }

  let sessionsSize = 0;
  let sharedSize = 0;
  let sessionsCount = 0;
  let sharedLastModifiedMs = 0;
  let otherSize = 0;
  if (tasks.length > 0) {
    const results = await Promise.all(tasks);
    for (const result of results) {
      if (!result) continue;
      if (result.part === 'sessions') {
        sessionsSize = result.size;
        // sessionsCount 的口径：sessions/ 下实际存在的会话目录个数（进行中的和崩溃残留的都算）
        sessionsCount = result.sessionDirCount;
      } else if (result.part === 'shared') {
        sharedSize = result.size;
        sharedLastModifiedMs = result.newestFileMtimeMs;
      } else {
        otherSize += result.size;
      }
    }
  }

  return {
    entry: { userId, sessionsSize, sharedSize, sessionsCount, sharedLastModifiedMs },
    // 用户目录的总字节数（= 它对系统合计的贡献）
    userTotalSize: sessionsSize + sharedSize + otherSize,
  };
}

/** 根目录下一个条目的统计结果：要么是某用户的统计，要么是只进系统合计的占用 */
type RootEntryResult =
  | { part: 'systemOnly'; size: number }
  | { part: 'user'; userEntry: UserStorageUsageEntry; userTotalSize: number }
  | null;

/** 扫描根目录下的一个条目（并发单位）：用户目录 / 兼容布局 sessions/ / 非数字目录 / 根文件 */
async function scanRootEntry(root: string, entry: Dirent, limiter: FsLimiter): Promise<RootEntryResult> {
  const fullPath = path.join(root, entry.name);
  if (entry.isDirectory()) {
    // 兼容布局 <root>/sessions/<sessionId>：不属于任何用户，只计入系统合计
    if (entry.name === 'sessions') {
      const scan = await scanDirectoryTree(fullPath, limiter);
      return { part: 'systemOnly', size: scan.size };
    }
    const userId = Number.parseInt(entry.name, 10);
    if (!Number.isFinite(userId)) {
      // 名字不是数字的目录：不属于任何用户，只计入系统合计（旧实现由整树扫描覆盖到）
      const scan = await scanDirectoryTree(fullPath, limiter);
      return { part: 'systemOnly', size: scan.size };
    }
    const { entry: userEntry, userTotalSize } = await scanUserDirectory(userId, fullPath, limiter);
    return { part: 'user', userEntry, userTotalSize };
  }
  if (entry.isFile()) {
    const stats = await statFileLimited(fullPath, limiter);
    return stats ? { part: 'systemOnly', size: stats.size } : null;
  }
  return null;
}

/**
 * 扫描用户数据根目录，按用户汇总磁盘占用：整棵树只走一遍（每个文件 stat 一次），
 * 文件的 stat 与目录遍历受限并发（STORAGE_SCAN_MAX_CONCURRENT_STATS）。
 */
async function scanUserStorageUsage(): Promise<UserStorageReport> {
  const root = getUserDataRoot();

  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    // 根目录还不存在（还没有任何会话跑过）：全是 0，不是错误
    return { users: [], totalUserDataSize: 0, totalUsers: 0 };
  }

  const limiter = new FsLimiter(STORAGE_SCAN_MAX_CONCURRENT_STATS);
  const users: UserStorageUsageEntry[] = [];
  let totalUserDataSize = 0;
  let totalUsers = 0;

  const tasks: Array<Promise<RootEntryResult>> = [];
  for (const entry of entries) {
    tasks.push(scanRootEntry(root, entry, limiter));
  }

  if (tasks.length > 0) {
    const results = await Promise.all(tasks);
    for (const result of results) {
      if (!result) continue;
      if (result.part === 'user') {
        totalUsers++;
        users.push(result.userEntry);
        totalUserDataSize += result.userTotalSize;
      } else {
        totalUserDataSize += result.size;
      }
    }
  }

  users.sort((a, b) => a.userId - b.userId);
  // 定义不变：totalUserDataSize = 整个用户数据根目录的字节数（含不计入任何用户的条目）
  return { users, totalUserDataSize, totalUsers };
}

/**
 * 扫描用户数据根目录，按用户汇总磁盘占用。
 *
 * 同一时间只有一个扫描在跑（B-09 修复）：扫描进行中时后来的调用等同一个结果；
 * **不缓存**——一次扫描结束后再来调用就重新扫（用户点「清理」以后页面会刷新，必须立刻反映新数字）。
 * 扫描出错时所有等待者拿到同一个错误，状态在 finally 里清掉，下一次调用能正常重新扫描。
 */
let inFlightReport: Promise<UserStorageReport> | null = null;

export function reportUserStorageUsage(): Promise<UserStorageReport> {
  if (inFlightReport) return inFlightReport;
  inFlightReport = scanUserStorageUsage().finally(() => {
    inFlightReport = null;
  });
  return inFlightReport;
}

/**
 * 路径安全：由 userId 推导出它在用户数据根目录下的目录，并确认解析后仍在根目录之内。
 * userId 会被拼进递归删除的路径，绝不能让调用方借它指到根目录之外。越界返回 null（调用方拒绝并留日志）。
 */
export function resolveUserDirInsideRoot(root: string, userId: string | number): string | null {
  const candidate = path.resolve(root, String(userId));
  return resolvePathInsideRoots(candidate, [root]);
}

/** 这个用户是否有进行中的会话（活跃目录集合里有没有落在该用户目录之下的） */
function userHasActiveSession(
  root: string,
  userId: string | number,
  activeSessionDirs: Set<string> | undefined
): boolean {
  if (!activeSessionDirs || activeSessionDirs.size === 0) return false;
  const userDir = resolveUserDirInsideRoot(root, userId);
  if (!userDir) return false;
  for (const dir of activeSessionDirs) {
    const resolved = path.resolve(dir);
    if (resolved === userDir) return true;
    const relative = path.relative(userDir, resolved);
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) return true;
  }
  return false;
}

/** 删目录并记下释放的空间；目录本来就不存在不算「删到」；单目录失败只记日志，不影响其它目录 */
async function removeDirMeasured(dir: string): Promise<{ freed: number; deleted: boolean }> {
  try {
    await fs.stat(dir);
  } catch {
    return { freed: 0, deleted: false };
  }
  const freed = await getDirectorySize(dir);
  try {
    await fs.rm(dir, { recursive: true, force: true });
    return { freed, deleted: true };
  } catch (error: unknown) {
    logger.warn(`清理目录失败 ${dir}: ${error}`);
    return { freed: 0, deleted: false };
  }
}

/**
 * 清理用户数据（CleanupUserData RPC 的实现）。
 *
 * - type 含 sessions 时：有进行中会话的用户整户跳过并回传（现状的整目录 rm -rf 会删掉正在跑的会话）
 * - type 含 shared 且带 olderThanDays 时：只删「目录里最新一个文件的修改时间」早于 N 天前的共享目录
 * - 兼容布局 <root>/sessions/<sessionId> 的目录不删（它只由每小时一次的孤儿清理按保留时间处理）
 * - 只删 getUserDataRoot() 之下由 userId 推导出来的目录；路径越界拒绝并留日志
 */
export async function cleanupUserData(options: {
  userIds?: number[];
  type: CleanupType;
  olderThanDays?: number;
  activeSessionDirs?: Set<string>;
}): Promise<CleanupUserDataResult> {
  const root = getUserDataRoot();
  const { type, olderThanDays, activeSessionDirs } = options;
  const result: CleanupUserDataResult = { freedSpace: 0, deletedCount: 0, skippedUserIds: [], details: [] };

  const includeSessions = type === 'sessions' || type === 'all';
  const includeShared = type === 'shared' || type === 'all';

  const userIds = options.userIds ?? (await listUserIds(root));
  for (const userId of userIds) {
    const userDir = resolveUserDirInsideRoot(root, userId);
    if (!userDir) {
      logger.warn(`拒绝清理用户数据：用户目录不在用户数据根目录之内 (userId: ${userId}, root: ${root})`);
      continue;
    }

    // 有进行中会话的用户整户跳过（type 含 sessions 时）
    if (includeSessions && userHasActiveSession(root, userId, activeSessionDirs)) {
      logger.info(`用户有进行中的会话，整户跳过清理 (userId: ${userId})`);
      result.skippedUserIds.push(userId);
      continue;
    }

    let userFreed = 0;
    let userDeleted = false;

    if (includeSessions) {
      const sessionsDir = path.join(userDir, 'sessions');
      const { freed, deleted } = await removeDirMeasured(sessionsDir);
      userFreed += freed;
      userDeleted = userDeleted || deleted;
      result.freedSpace += freed;
      if (deleted) result.deletedCount++;
    }

    if (includeShared) {
      const sharedDir = path.join(userDir, 'shared');
      if (olderThanDays !== undefined && olderThanDays > 0) {
        const { deleted, freed } = await removeSharedDirIfExpired(
          root,
          userId,
          sharedDir,
          olderThanDays,
          activeSessionDirs
        );
        userFreed += freed;
        userDeleted = userDeleted || deleted;
        result.freedSpace += freed;
        if (deleted) result.deletedCount++;
      } else {
        const { freed, deleted } = await removeDirMeasured(sharedDir);
        userFreed += freed;
        userDeleted = userDeleted || deleted;
        result.freedSpace += freed;
        if (deleted) result.deletedCount++;
      }
    }

    result.details.push({ userId, freedSpace: userFreed, deleted: userDeleted });
  }

  return result;
}

/** 根目录下的用户目录（数字目录名），升序 */
async function listUserIds(root: string): Promise<number[]> {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const ids: number[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'sessions') continue;
    const id = Number.parseInt(entry.name, 10);
    if (Number.isFinite(id)) ids.push(id);
  }
  return ids.sort((a, b) => a - b);
}

/**
 * 共享目录过期判定：目录里最新一个文件的修改时间早于 N 天前才删。
 * 正在用的共享会话目录不删（保守起见在时间判定之外再加一道）。
 */
async function removeSharedDirIfExpired(
  root: string,
  userId: string | number,
  sharedDir: string,
  olderThanDays: number,
  activeSessionDirs: Set<string> | undefined
): Promise<{ deleted: boolean; freed: number }> {
  if (userHasActiveSession(root, userId, activeSessionDirs)) {
    logger.info(`共享目录正在被活跃会话使用，跳过过期清理 (userId: ${userId})`);
    return { deleted: false, freed: 0 };
  }

  const newestMtimeMs = await getNewestFileMtimeMs(sharedDir);
  if (newestMtimeMs === 0) return { deleted: false, freed: 0 }; // 目录不存在或为空
  const cutoff = Date.now() - olderThanDays * 24 * 60 * 60 * 1000;
  if (newestMtimeMs >= cutoff) return { deleted: false, freed: 0 }; // 还在 N 天内用过，不删

  const { freed, deleted } = await removeDirMeasured(sharedDir);
  if (deleted) {
    logger.info(
      `已清理过期共享目录 (userId: ${userId}, 最新文件: ${new Date(newestMtimeMs).toISOString()}, 释放: ${freed} 字节)`
    );
  }
  return { deleted, freed };
}

/**
 * 每天一次的过期共享目录清理（本机定时任务用）：扫全部用户，删「最新一个文件的修改时间」
 * 早于 SHARED_CLEANUP_AGE_DAYS 天前的共享目录。兼容布局 <root>/sessions/<sessionId> 不碰。
 */
export async function cleanupExpiredSharedDirs(
  activeSessionDirs?: Set<string>,
  olderThanDays?: number
): Promise<{ freedSpace: number; deletedCount: number }> {
  const days = olderThanDays ?? sharedCleanupAgeDays();
  const result = await cleanupUserData({ type: 'shared', olderThanDays: days, activeSessionDirs });
  return { freedSpace: result.freedSpace, deletedCount: result.deletedCount };
}

/**
 * 共享会话结束（该用户最后一个）时清缓存、留登录状态：只删显式清单里的四类，失败只记日志、目录保留。
 */
export async function cleanupSharedProfileCaches(sharedDir: string): Promise<void> {
  for (const subDir of SHARED_CACHE_CLEANUP_SUBDIRS) {
    const target = path.join(sharedDir, subDir);
    try {
      await fs.rm(target, { recursive: true, force: true });
    } catch (error: unknown) {
      logger.warn(`清理共享目录缓存失败（目录保留） ${target}: ${error}`);
    }
  }
  // 根目录的 BrowserMetrics*.pma
  try {
    const entries = await fs.readdir(sharedDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!SHARED_CACHE_CLEANUP_ROOT_FILE_PATTERN.test(entry.name)) continue;
      const target = path.join(sharedDir, entry.name);
      try {
        await fs.rm(target, { recursive: true, force: true });
      } catch (error: unknown) {
        logger.warn(`清理共享目录缓存失败（目录保留） ${target}: ${error}`);
      }
    }
  } catch {
    // 共享目录不存在（还没创建过），没什么可清的
  }
}

/**
 * browser-lifecycle 在共享会话关闭时调用的入口：开关关闭时什么都不做；清理失败只记日志、目录保留。
 */
export async function maybeCleanupSharedCachesOnClose(sharedDir: string, sessionId: string): Promise<void> {
  if (!isSharedCacheCleanupEnabled()) {
    logger.info(`共享会话缓存清理已关闭 (SHARED_CLEANUP_ON_CLOSE=false, sessionId: ${sessionId})`);
    return;
  }
  try {
    await cleanupSharedProfileCaches(sharedDir);
    logger.info(`已清理共享目录缓存，登录状态保留 (sessionId: ${sessionId})`);
  } catch (error: unknown) {
    logger.warn(`清理共享目录缓存失败（目录保留） (sessionId: ${sessionId}):`, error);
  }
}
