import { logger } from '@shared/utils/logger.js';

/**
 * 容量与空闲监控的进程内计数（issue #107）。
 *
 * 过载 / 回退 / 拒绝 / 回收这些事件以前只有单条日志，想统计只能 grep 全量日志。这里按机器累计次数，
 * 由每条心跳末尾的一条 INFO 汇总日志带出来（见 logCapacityHeartbeat），一行看清一台机器。
 *
 * 只是进程内计数：管理端重启归零，也不落库（machines 表不加列）。要历史趋势 / 出指标时再加。
 * 回退和拒绝是「一次分配」级别的事件，但发生在所有候选机器都过载时，这里给每一台过载的候选机器各记一次。
 */

export interface MachineCapacityCounters {
  /** 发出过多少次回收空闲会话的请求（分配时腾位置 + 持续过载心跳，含失败的请求） */
  reclaimRequests: number;
  /** 这些请求实际回收掉的会话数 */
  reclaimReclaimed: number;
  /** 收到过多少条指标超阈值的心跳 */
  overloadHeartbeats: number;
  /** 全部候选机器过载、开关关闭而回退成按实例数分配的次数 */
  overloadFallbacks: number;
  /** 全部候选机器过载而拒绝分配（503）的次数 */
  overloadRejects: number;
}

const counters = new Map<string, MachineCapacityCounters>();

function get(machineId: string): MachineCapacityCounters {
  let entry = counters.get(machineId);
  if (!entry) {
    entry = {
      reclaimRequests: 0,
      reclaimReclaimed: 0,
      overloadHeartbeats: 0,
      overloadFallbacks: 0,
      overloadRejects: 0,
    };
    counters.set(machineId, entry);
  }
  return entry;
}

/** 读取某台机器的累计值（只读副本；没记录过时全是 0） */
export function getCapacityCounters(machineId: string): MachineCapacityCounters {
  return { ...get(machineId) };
}

/** 一次回收请求结束（成功、失败、旧机器端 UNIMPLEMENTED 都算一次请求） */
export function recordReclaimRequest(machineId: string, reclaimedCount: number): void {
  const entry = get(machineId);
  entry.reclaimRequests += 1;
  entry.reclaimReclaimed += reclaimedCount;
}

/** 收到一条指标超阈值的心跳 */
export function recordOverloadHeartbeat(machineId: string): void {
  get(machineId).overloadHeartbeats += 1;
}

/** 一次分配里所有候选机器都过载：回退还是拒绝，给每台过载的候选机器各记一次 */
export function recordOverloadOutcome(machineIds: string[], outcome: 'fallback' | 'reject'): void {
  for (const machineId of machineIds) {
    const entry = get(machineId);
    if (outcome === 'fallback') {
      entry.overloadFallbacks += 1;
    } else {
      entry.overloadRejects += 1;
    }
  }
}

/** 仅供测试：清空全部计数 */
export function resetCapacityStats(): void {
  counters.clear();
}

export interface CapacityHeartbeatSummary {
  machineId: string;
  /** 机器名（没有就用 id） */
  machineName?: string;
  /** 心跳上报的存活会话数 / 机器并发槽上限 */
  activeSessions: number;
  maxSessions: number;
  /** 本条心跳的指标是否超过阈值；阈值判断没跑成时为 'unknown'（不冒充 false） */
  overloaded: boolean | 'unknown';
  /** 过载原因（如 `cpu 96%`），没过载时不带 */
  overloadReason?: string;
  /**
   * 宿主机全局 CPU 使用率（%）。只用来在实例数相同的机器之间降权，不参与过载判定；
   * 旧机器端不报（或报 0 = 未知），此时为 undefined，日志里不打
   */
  hostCpuUsage?: number;
  /** 本心跳里最久没有客户端活动的会话空闲了多少毫秒；没有已接入的会话时为 undefined */
  maxIdleMs?: number;
}

/**
 * 每条心跳处理完打一条 INFO：一行看清一台机器的容量、过载和各类累计次数。
 * 故意用 INFO 而不是 debug：这条就是给人看的（30 秒一条不算多），debug 级别在生产默认不输出，等于没打。
 */
export function logCapacityHeartbeat(summary: CapacityHeartbeatSummary): string {
  const counters = getCapacityCounters(summary.machineId);
  const idleText = summary.maxIdleMs === undefined ? '-' : `${Math.floor(summary.maxIdleMs / 1000)}s`;
  const line =
    `容量心跳 (${summary.machineName || summary.machineId}, 会话 ${summary.activeSessions}/${summary.maxSessions}, ` +
    `过载 ${summary.overloaded}${summary.overloadReason ? ` (${summary.overloadReason})` : ''}` +
    `${summary.hostCpuUsage === undefined ? '' : `, 宿主机 CPU ${summary.hostCpuUsage}%`}, 最久空闲 ${idleText}, ` +
    `回收请求 累计 ${counters.reclaimRequests}/实际回收 ${counters.reclaimReclaimed}, ` +
    `过载心跳 ${counters.overloadHeartbeats}, 全部过载回退 ${counters.overloadFallbacks}/拒绝 ${counters.overloadRejects})`;
  logger.info(line);
  return line;
}
