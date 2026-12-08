import { logger } from '@shared/utils/logger.js';
import { MachineModel } from '../models/machine.model.js';

/**
 * 管理端的存储「下发与汇总」层（B-09）。
 *
 * 浏览器 profile 实际落在各机器端的用户数据目录里，管理端不再统计 / 删除自己盘上的 data/user-data：
 * 这里向所有在线机器并发下发 ReportUserStorageUsage / CleanupUserData 并汇总结果。
 *
 * 调用约定（照 ReclaimIdleSessions 的现状写）：
 * - 每台机器一次 unary 调用（withDeadline 30 秒），多台机器并发（Promise.all，机器数量是个位数）
 * - pool 里没有的机器（不在线）不发调用，计为 offline
 * - 调用出错（超时、旧版机器端回 UNIMPLEMENTED）按「这台机器没统计到 / 没清到」处理，不让整个接口失败，
 *   错误只记日志（照 session-reclaim.service 的兜底写法）
 */

export interface MachineUsageEntry {
  machineId: string;
  machineName: string;
  sessionsSize: number;
  sharedSize: number;
  sessionsCount: number;
  /** 该机器上这个用户共享目录里最新一个文件的修改时间；没有共享目录时为 0 */
  sharedLastModifiedMs: number;
}

/** 同名用户跨机器汇总后的一行 */
export interface AggregatedUserUsage {
  userId: number;
  sessionsSize: number;
  sharedSize: number;
  totalSize: number;
  sessionsCount: number;
  /** 这个用户的数据分布在哪些机器上（各机器相加 = 这一行） */
  machines: MachineUsageEntry[];
  /** 所有机器里该用户共享目录的最新文件修改时间；机器端没报时为 0（管理端把它转成 null） */
  sharedLastModifiedMs: number;
}

export interface ClusterStatsResult {
  /** userId → 汇总结果（只含有数据汇报的机器上出现过的用户） */
  users: Map<number, AggregatedUserUsage>;
  /** 各在线机器的用户数据根目录合计（兼容布局 <root>/sessions/<id> 也算在内） */
  totalUserDataSize: number;
  /** 有数据汇报的机器上出现过的去重用户数 */
  totalUsers: number;
  /** 已登记但不在线（这次没统计到）的机器 */
  offlineMachines: Array<{ machineId: string; machineName: string }>;
  /** 在线但调用失败的机器（旧版机器端 UNIMPLEMENTED / 超时），只记日志、不计入统计 */
  failedMachines: Array<{ machineId: string; machineName: string; error: string }>;
  /** 参与了这次统计的机器数 */
  respondedMachines: number;
}

export interface MachineCleanupOutcome {
  machineId: string;
  machineName: string;
  freedSpace: number;
  deletedCount: number;
  /** 这台机器上有进行中会话被整户跳过的用户 */
  skippedUserIds: number[];
  /** 这台机器按用户的释放明细（旧版机器端不回，按空数组处理） */
  userDetails: Array<{ userId: number; freedSpace: number; deleted: boolean }>;
}

export interface ClusterCleanupResult {
  freedSpace: number;
  deletedCount: number;
  /** 每台机器各自的结果（聚合接口用来按用户拼 details） */
  machineResults: MachineCleanupOutcome[];
  /** 有进行中会话被整户跳过的用户（跨机器去重） */
  activeSkippedUserIds: number[];
  /** 没清到的机器：不在线的 + 在线但调用失败的 */
  skippedMachines: Array<{ machineId: string; machineName: string }>;
}

export interface RegisteredMachine {
  id: string;
  hostname: string;
}

/** 已登记的机器列表（id + 名称）。查库失败视为「没有任何机器」，接口照常返回空统计 */
async function listRegisteredMachines(): Promise<RegisteredMachine[]> {
  try {
    const { items } = await MachineModel.findAll({ page: '1', limit: '10000' });
    return items.map((machine) => ({ id: machine.id, hostname: machine.hostname }));
  } catch (error: unknown) {
    logger.error('查询已登记机器列表失败，按空列表处理:', error);
    return [];
  }
}

/** 拿 connectionManager（动态 import：machine-grpc/index.ts 在 import 时就加载 proto 并创建连接管理器） */
async function getConnectionManager() {
  const { connectionManager } = await import('./machine-grpc/index.js');
  return connectionManager;
}

function warnFailed(machine: RegisteredMachine, what: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  logger.warn(`${what}失败，按这台机器${what === '存储统计' ? '没统计到' : '没清到'}处理 (${machine.id}):`, error);
  return message;
}

/**
 * 向所有在线机器拉取用户存储统计并按用户汇总。
 * 任何一台机器失败都不影响其它机器的结果，也不让调用失败。
 */
export async function collectClusterStorageStats(): Promise<ClusterStatsResult> {
  const machines = await listRegisteredMachines();
  const connectionManager = await getConnectionManager();

  const online: RegisteredMachine[] = [];
  const offlineMachines: Array<{ machineId: string; machineName: string }> = [];
  for (const machine of machines) {
    if (connectionManager.isConnected(machine.id)) {
      online.push(machine);
    } else {
      offlineMachines.push({ machineId: machine.id, machineName: machine.hostname });
    }
  }

  const users = new Map<number, AggregatedUserUsage>();
  const failedMachines: Array<{ machineId: string; machineName: string; error: string }> = [];
  let totalUserDataSize = 0;
  let respondedMachines = 0;

  await Promise.all(
    online.map(async (machine) => {
      let report;
      try {
        report = await connectionManager.reportUserStorageUsage(machine.id);
      } catch (error: unknown) {
        // 旧版本机器端没有这个 RPC 会回 UNIMPLEMENTED：按「这台机器没统计到」处理，不失败
        failedMachines.push({
          machineId: machine.id,
          machineName: machine.hostname,
          error: warnFailed(machine, '存储统计', error),
        });
        return;
      }
      respondedMachines++;
      totalUserDataSize += report.totalUserDataSize;

      for (const usage of report.users) {
        const existing = users.get(usage.user_id);
        const entry: MachineUsageEntry = {
          machineId: machine.id,
          machineName: machine.hostname,
          sessionsSize: usage.sessions_size,
          sharedSize: usage.shared_size,
          sessionsCount: usage.sessions_count,
          sharedLastModifiedMs: usage.shared_last_modified_ms,
        };
        if (existing) {
          existing.sessionsSize += entry.sessionsSize;
          existing.sharedSize += entry.sharedSize;
          existing.totalSize += entry.sessionsSize + entry.sharedSize;
          existing.sessionsCount += entry.sessionsCount;
          existing.sharedLastModifiedMs = Math.max(existing.sharedLastModifiedMs, entry.sharedLastModifiedMs);
          existing.machines.push(entry);
        } else {
          users.set(usage.user_id, {
            userId: usage.user_id,
            sessionsSize: entry.sessionsSize,
            sharedSize: entry.sharedSize,
            totalSize: entry.sessionsSize + entry.sharedSize,
            sessionsCount: entry.sessionsCount,
            sharedLastModifiedMs: entry.sharedLastModifiedMs,
            machines: [entry],
          });
        }
      }
    })
  );

  return {
    users,
    totalUserDataSize,
    totalUsers: users.size,
    offlineMachines,
    failedMachines,
    respondedMachines,
  };
}

/**
 * 向所有在线机器下发用户数据清理并汇总。
 * 不在线 / 调用失败的机器进 skippedMachines；机器端跳过的有进行中会话的用户去重后进 activeSkippedUserIds。
 */
export async function cleanupClusterUserData(params: {
  userIds?: number[];
  type: 'sessions' | 'shared' | 'all';
  olderThanDays?: number;
}): Promise<ClusterCleanupResult> {
  const machines = await listRegisteredMachines();
  const connectionManager = await getConnectionManager();

  const online: RegisteredMachine[] = [];
  const skippedMachines: Array<{ machineId: string; machineName: string }> = [];
  for (const machine of machines) {
    if (connectionManager.isConnected(machine.id)) {
      online.push(machine);
    } else {
      skippedMachines.push({ machineId: machine.id, machineName: machine.hostname });
    }
  }

  const machineResults: MachineCleanupOutcome[] = [];
  const skippedUserIds = new Set<number>();

  // 逐台等结果后汇总（Promise.all 并发下发）：任何一台失败不影响其它机器的结果
  await Promise.all(
    online.map(async (machine) => {
      try {
        const response = await connectionManager.cleanupUserData(machine.id, {
          userIds: params.userIds,
          type: params.type,
          olderThanDays: params.olderThanDays,
        });
        for (const id of response.skipped_user_ids) {
          skippedUserIds.add(id);
        }
        machineResults.push({
          machineId: machine.id,
          machineName: machine.hostname,
          freedSpace: response.freed_space,
          deletedCount: response.deleted_count,
          skippedUserIds: response.skipped_user_ids,
          // 机器端按 proto 字段名（user_id / freed_space）上报，这里归一成管理端口径
          userDetails: (response.details ?? []).map((detail) => ({
            userId: Number(detail.user_id),
            freedSpace: Number(detail.freed_space),
            deleted: detail.deleted,
          })),
        });
      } catch (error: unknown) {
        // 旧版本机器端没有这个 RPC 会回 UNIMPLEMENTED：按「这台机器没清到」处理，不失败
        warnFailed(machine, '用户数据清理', error);
        skippedMachines.push({ machineId: machine.id, machineName: machine.hostname });
      }
    })
  );

  const freedSpace = machineResults.reduce((sum, result) => sum + result.freedSpace, 0);
  const deletedCount = machineResults.reduce((sum, result) => sum + result.deletedCount, 0);

  return {
    freedSpace,
    deletedCount,
    machineResults,
    activeSkippedUserIds: [...skippedUserIds].sort((a, b) => a - b),
    // 顺序确定化（不在线的先入列、调用失败的后补），按机器 ID 排序给调用方一个稳定的输出
    skippedMachines: skippedMachines.sort((a, b) => a.machineId.localeCompare(b.machineId)),
  };
}
