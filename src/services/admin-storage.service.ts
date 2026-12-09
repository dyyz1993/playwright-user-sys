import { OperationLogModel } from '../models/operation-log.model.js';
import { UserModel } from '../models/user.model.js';
import { logger } from '@shared/utils/logger.js';
import { StorageService } from './storage.service.js';
import { STORAGE_CONFIG } from '../config/storage.config.js';
import {
  collectClusterStorageStats,
  cleanupClusterUserData,
  type ClusterStatsResult,
} from './admin-storage-cluster.service.js';

/**
 * 管理端存储接口的编排层（B-09 起：统计与清理向在线机器下发并汇总，见 admin-storage-cluster.service）。
 * 对外的出参字段（原有字段）语义不变；新字段全部可选。
 */

export interface StorageStatsUserRow {
  userId: number;
  username: string;
  sessionsSize: number;
  sharedSize: number;
  totalSize: number;
  sessionsCount: number;
  isOverLimit: boolean;
  /** 该用户的数据分布在哪些机器上（各机器相加 = 这一行）；没有机器有该用户的数据时不出现 */
  machines?: Array<{
    machineId: string;
    machineName: string;
    sessionsSize: number;
    sharedSize: number;
  }>;
  /** 该用户所有共享目录里最新一个文件的修改时间；没有共享目录（或机器都没报）时为 null */
  sharedLastModified?: number | null;
}

export async function getStorageStats(query: {
  userId?: number;
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: 'totalSize' | 'username' | 'sessionsSize' | 'sharedSize';
  sortOrder?: 'asc' | 'desc';
}): Promise<{
  users: StorageStatsUserRow[];
  total: number;
  page: number;
  limit: number;
  offlineMachines?: number;
  /** 在线但这次没统计到的机器数（旧版机器端回 UNIMPLEMENTED 或响应超时） */
  failedMachines?: number;
}> {
  const cluster = await collectClusterStorageStats();
  const offlineMachines = cluster.offlineMachines.length;
  // 为 0 时不带字段，写法和 offlineMachines 一致
  const failedMachines = cluster.failedMachines.length;

  if (query.userId) {
    const user = await UserModel.findById(query.userId);
    if (!user) {
      throw new Error('用户不存在');
    }

    return {
      users: [buildUserRow(user.id, user.username, cluster)],
      total: 1,
      page: 1,
      limit: 1,
      offlineMachines,
      ...(failedMachines > 0 ? { failedMachines } : {}),
    };
  }

  // 全量：数据库用户为基础（搜索过滤照旧），机器端统计按用户合并；只在磁盘上有数据的用户有 machines[]
  const { items } = await UserModel.findAll({
    page: '1',
    limit: '10000',
    ...(query.search && { search: query.search }),
  });

  const rows = items.map((user) => buildUserRow(user.id, user.username, cluster));

  const page = query.page || 1;
  const limit = query.limit || 20;
  const sortBy = query.sortBy || 'totalSize';
  const sortOrder = query.sortOrder || 'desc';

  rows.sort((a, b) => {
    const comparison = sortOrder === 'asc' ? 1 : -1;
    if (sortBy === 'totalSize') {
      return (a.totalSize - b.totalSize) * comparison;
    } else if (sortBy === 'sessionsSize') {
      return (a.sessionsSize - b.sessionsSize) * comparison;
    } else if (sortBy === 'sharedSize') {
      return (a.sharedSize - b.sharedSize) * comparison;
    } else if (sortBy === 'username') {
      return a.username.localeCompare(b.username) * comparison;
    }
    return 0;
  });

  const startIndex = (page - 1) * limit;
  return {
    users: rows.slice(startIndex, startIndex + limit),
    total: rows.length,
    page,
    limit,
    offlineMachines,
    ...(failedMachines > 0 ? { failedMachines } : {}),
  };
}

/** 一行统计：机器端汇总数据 + 配额口径（合计 > MAX_TOTAL_SIZE_PER_USER 标红，不拦任何操作） */
function buildUserRow(userId: number, username: string, cluster: ClusterStatsResult): StorageStatsUserRow {
  const usage = cluster.users.get(userId);
  const totalSize = usage ? usage.totalSize : 0;
  return {
    userId,
    username,
    sessionsSize: usage ? usage.sessionsSize : 0,
    sharedSize: usage ? usage.sharedSize : 0,
    totalSize,
    sessionsCount: usage ? usage.sessionsCount : 0,
    isOverLimit: totalSize > STORAGE_CONFIG.MAX_TOTAL_SIZE_PER_USER,
    ...(usage && usage.machines.length > 0
      ? {
          machines: usage.machines.map((machine) => ({
            machineId: machine.machineId,
            machineName: machine.machineName,
            sessionsSize: machine.sessionsSize,
            sharedSize: machine.sharedSize,
          })),
        }
      : {}),
    sharedLastModified: usage && usage.sharedLastModifiedMs > 0 ? usage.sharedLastModifiedMs : null,
  };
}

/** 补用户名（activeSkipped 用）；用户已被删除时回落到 id 字符串，保证机器端跳过的事实仍被上报 */
async function usernameFor(userId: number): Promise<string> {
  try {
    const user = await UserModel.findById(userId);
    return user?.username ?? String(userId);
  } catch {
    return String(userId);
  }
}

export async function cleanupUserData(
  userIds: number[],
  type: 'sessions' | 'shared' | 'all',
  adminId: number
): Promise<{
  cleanedUsers: number;
  freedSpace: number;
  details: Array<{ userId: number; username: string; freedSpace: number }>;
  skippedMachines?: Array<{ machineId: string; machineName: string }>;
  activeSkipped?: Array<{ userId: number; username: string }>;
}> {
  const cluster = await cleanupClusterUserData({ userIds, type });

  // 按用户拼 details：同一用户跨机器的释放空间相加（机器端按户上报明细；旧版机器端没有明细时按 0 处理）
  const freedByUser = new Map<number, number>();
  for (const machine of cluster.machineResults) {
    for (const detail of machine.userDetails) {
      freedByUser.set(detail.userId, (freedByUser.get(detail.userId) ?? 0) + detail.freedSpace);
    }
  }

  const details: Array<{ userId: number; username: string; freedSpace: number }> = [];
  for (const userId of userIds) {
    // 与旧版语义一致：cleanedUsers 只算真正删到了东西的用户
    const freedSpace = freedByUser.get(userId) ?? 0;
    if (freedSpace <= 0) continue;
    const user = await UserModel.findById(userId);
    details.push({ userId, username: user?.username ?? String(userId), freedSpace });
  }

  const cleanedUsers = details.length;
  const activeSkipped = await Promise.all(
    cluster.activeSkippedUserIds.map(async (userId) => ({ userId, username: await usernameFor(userId) }))
  );

  try {
    await OperationLogModel.create({
      admin_id: adminId,
      action: '清理用户存储',
      details: {
        type,
        userIds,
        cleanedUsers,
        freedSpace: cluster.freedSpace,
        skippedMachines: cluster.skippedMachines,
        activeSkippedUserIds: cluster.activeSkippedUserIds,
      },
    });
  } catch (err: unknown) {
    logger.warn('记录操作日志失败:', err);
  }

  return {
    cleanedUsers,
    freedSpace: cluster.freedSpace,
    details,
    ...(cluster.skippedMachines.length > 0 ? { skippedMachines: cluster.skippedMachines } : {}),
    ...(activeSkipped.length > 0 ? { activeSkipped } : {}),
  };
}

export async function cleanupAllOldData(
  days: number | undefined,
  adminId: number
): Promise<{
  deletedCount: number;
  freedSpace: number;
  skippedMachines?: Array<{ machineId: string; machineName: string }>;
}> {
  // days 缺省时用 SHARED_CLEANUP_AGE_DAYS（环境变量，不设 30）
  const cleanupDays = days ?? STORAGE_CONFIG.SHARED_CLEANUP_AGE_DAYS;
  const cluster = await cleanupClusterUserData({ type: 'shared', olderThanDays: cleanupDays });

  try {
    await OperationLogModel.create({
      admin_id: adminId,
      action: '清理旧数据',
      details: {
        days: cleanupDays,
        deletedCount: cluster.deletedCount,
        freedSpace: cluster.freedSpace,
        skippedMachines: cluster.skippedMachines,
      },
    });
  } catch (err: unknown) {
    logger.warn('记录操作日志失败:', err);
  }

  return {
    deletedCount: cluster.deletedCount,
    freedSpace: cluster.freedSpace,
    ...(cluster.skippedMachines.length > 0 ? { skippedMachines: cluster.skippedMachines } : {}),
  };
}

export async function getSystemStorageStats(): Promise<{
  totalUsers: number;
  totalStorageSize: number;
  uploadsSize: number;
  screenshotsSize: number;
  tempSize: number;
  userStorageSize: number;
  offlineMachines?: number;
  /** 在线但这次没统计到的机器数（旧版机器端回 UNIMPLEMENTED 或响应超时） */
  failedMachines?: number;
}> {
  // 管理端自己的数据目录（uploads / screenshots / temp）还在本机，继续按目录统计；
  // 用户数据在机器端，走集群汇总（管理端不再读自己盘上的 data/user-data）
  const [uploadsSize, screenshotsSize, tempSize, cluster] = await Promise.all([
    StorageService.getDirectorySize('data/uploads'),
    StorageService.getDirectorySize('data/screenshots'),
    StorageService.getDirectorySize('data/temp'),
    collectClusterStorageStats(),
  ]);

  return {
    // 各在线机器上有磁盘数据的去重用户数（旧口径是本机目录数；管理端自己盘上没有用户数据了）
    totalUsers: cluster.totalUsers,
    totalStorageSize: uploadsSize + screenshotsSize + tempSize + cluster.totalUserDataSize,
    uploadsSize,
    screenshotsSize,
    tempSize,
    userStorageSize: cluster.totalUserDataSize,
    ...(cluster.offlineMachines.length > 0 ? { offlineMachines: cluster.offlineMachines.length } : {}),
    ...(cluster.failedMachines.length > 0 ? { failedMachines: cluster.failedMachines.length } : {}),
  };
}
