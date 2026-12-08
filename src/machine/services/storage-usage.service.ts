import fs from 'fs/promises';
import path from 'path';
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
 * 计算目录的总字节数（递归）。目录不存在 / 不可访问返回 0，不让统计失败。
 */
export async function getDirectorySize(dirPath: string): Promise<number> {
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }

  let total = 0;
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await getDirectorySize(fullPath);
    } else if (entry.isFile()) {
      try {
        const stats = await fs.stat(fullPath);
        total += stats.size;
      } catch (error: unknown) {
        // 文件可能在扫描过程中被删掉，跳过
        logger.warn(`统计文件大小失败 ${fullPath}: ${error}`);
      }
    }
  }
  return total;
}

/**
 * 目录里最新一个文件的修改时间（递归取 mtime 最大值）。只看文件，不看目录本身——
 * 目录 mtime 只反映直接子项的增删，Chrome 在深层子目录写文件不动它，用它判过期会漏。
 * 目录不存在 / 没有文件返回 0。
 */
export async function getNewestFileMtimeMs(dirPath: string): Promise<number> {
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }

  let newest = 0;
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, await getNewestFileMtimeMs(fullPath));
    } else if (entry.isFile()) {
      try {
        const stats = await fs.stat(fullPath);
        newest = Math.max(newest, stats.mtimeMs);
      } catch {
        // 文件可能在扫描过程中被删掉，跳过
      }
    }
  }
  return newest;
}

/** sessions/ 下的会话目录个数（只数目录） */
async function countSessionDirs(sessionsDir: string): Promise<number> {
  try {
    const entries = await fs.readdir(sessionsDir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).length;
  } catch {
    return 0;
  }
}

/**
 * 路径安全：由 userId 推导出它在用户数据根目录下的目录，并确认解析后仍在根目录之内。
 * userId 会被拼进递归删除的路径，绝不能让调用方借它指到根目录之外。越界返回 null（调用方拒绝并留日志）。
 */
export function resolveUserDirInsideRoot(root: string, userId: string | number): string | null {
  const candidate = path.resolve(root, String(userId));
  return resolvePathInsideRoots(candidate, [root]);
}

/** 扫描用户数据根目录，按用户汇总磁盘占用 */
export async function reportUserStorageUsage(): Promise<UserStorageReport> {
  const root = getUserDataRoot();
  const users: UserStorageUsageEntry[] = [];
  let totalUsers = 0;

  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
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
      getDirectorySize(sessionsDir),
      getDirectorySize(sharedDir),
      countSessionDirs(sessionsDir),
      getNewestFileMtimeMs(sharedDir),
    ]);

    users.push({ userId, sessionsSize, sharedSize, sessionsCount, sharedLastModifiedMs });
  }

  users.sort((a, b) => a.userId - b.userId);
  const totalUserDataSize = await getDirectorySize(root);
  return { users, totalUserDataSize, totalUsers };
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
