import { env } from '../config/env.js';
import { logger } from '@shared/utils/logger.js';
import { MachineModel, describeMetricOverload } from '../models/machine.model.js';
import { machineBreaker } from './machine-circuit-breaker.service.js';
import type { ReclaimIdleSessionsResponse } from '../shared/types/grpc.js';
import { recordOverloadHeartbeat, recordReclaimRequest } from './capacity-stats.service.js';

/**
 * 资源紧张时提前回收空闲会话（issue #100）。
 *
 * 机器端负责「怎么回收」（按最久没有客户端消息的顺序关掉空闲时长达标的会话，见 ReclaimIdleSessions RPC），
 * 这里只负责「什么时候回收」：
 * - 分配新会话时并发槽全满（reclaimIdleSessionForCapacity）：先回收 1 个腾位置，回收不到再拒绝
 * - 心跳显示机器持续过载（handleHeartbeatOverload）：每条心跳回收 1 个
 * - 定时闲置回收（runIdleReclaimSweep）：周期性扫所有已连接机器，回收闲置超时的会话
 *   （忘记 release 的会话兜底：闲置浏览器不耗 CPU，纯堆积够不着上面两个触发条件）
 *
 * 被回收的会话由这里按过期结算（reason = resource_pressure）。机器端还会通过 Connect 流上报
 * closed + reason，谁先到不确定：两条路径都走 settleExpiredSession，靠 markExpired 的终态守卫保证只结算一次。
 *
 * 回收是「尽力而为」的附加动作：任何一步出错都只记日志，不能让创建会话或心跳处理失败。
 */

/** 连续多少条过载心跳才开始回收。CPU 采样窗口可能很短，单条心跳的尖峰不代表持续过载；
 * 回收会打断用户，宁可多等一条心跳（30 秒） */
export const OVERLOAD_RECLAIM_CONSECUTIVE_HEARTBEATS = 2;

export interface ReclaimResult {
  machineId: string;
  reclaimedSessionIds: string[];
  skipped: number;
}

export type ReclaimTrigger = 'capacity' | 'overload' | 'periodic';

const TRIGGER_LABELS: Record<ReclaimTrigger, string> = {
  capacity: '并发槽已满',
  overload: '机器持续过载',
  periodic: '定时闲置回收',
};

export interface ReclaimOverrides {
  /** 覆盖 env.SESSION_IDLE_RECLAIM_MIN_MS（定时闲置回收用它传自己的阈值，测试也用） */
  minIdleMs?: number;
}

/** 调用时读取开关：测试会在模块加载之后改它 */
function isReclaimEnabled(): boolean {
  return env.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE !== 'false';
}

const EMPTY_RESULT = (machineId: string): ReclaimResult => ({ machineId, reclaimedSessionIds: [], skipped: 0 });

/**
 * 让一台机器按「最久没有客户端消息」的顺序回收最多 maxCount 个空闲会话，并把回收掉的会话按过期结算。
 * 调用出错（机器未连接、超时、旧机器端没有这个 RPC 回 UNIMPLEMENTED 等）时返回空结果，不抛。
 */
export async function reclaimIdleSessionsOnMachine(
  machineId: string,
  options: { maxCount: number; trigger: ReclaimTrigger },
  overrides: ReclaimOverrides = {}
): Promise<ReclaimResult> {
  const minIdleMs = overrides.minIdleMs ?? env.SESSION_IDLE_RECLAIM_MIN_MS;

  let response: ReclaimIdleSessionsResponse;
  try {
    // 动态 import：machine-grpc/index.ts 在 import 时就加载 proto 并创建连接管理器
    const { connectionManager } = await import('./machine-grpc/index.js');
    response = await connectionManager.reclaimIdleSessions(machineId, { minIdleMs, maxCount: options.maxCount });
  } catch (error: unknown) {
    // 旧版本机器端没有这个 RPC，会回 UNIMPLEMENTED：按「一个都没回收」处理
    logger.warn(`回收空闲会话失败，按未回收处理 (${machineId}, 触发: ${options.trigger}):`, error);
    recordReclaimRequest(machineId, 0);
    return EMPTY_RESULT(machineId);
  }

  const reclaimedSessionIds = response?.reclaimed_session_ids ?? [];
  const skipped = response?.skipped ?? 0;
  recordReclaimRequest(machineId, reclaimedSessionIds.length);
  const triggerLabel = TRIGGER_LABELS[options.trigger];

  if (reclaimedSessionIds.length === 0) {
    // info 而不是 warn：机器持续过载时每条心跳都会走到这里（30 秒一次），没有可回收的本身不是异常。
    // 定时扫描每分钟 × 每台机器都要走这里，没扫到东西直接静默，不打日志
    if (options.trigger !== 'periodic') {
      logger.info(
        `资源紧张时没有可回收的空闲会话 (${machineId}, 触发: ${triggerLabel}, 空闲阈值 ${minIdleMs}ms, 最多 ${options.maxCount} 个, 跳过 ${skipped} 个)`
      );
    }
    return { machineId, reclaimedSessionIds, skipped };
  }

  const summary =
    options.trigger === 'periodic'
      ? `定时闲置回收 ${reclaimedSessionIds.length} 个会话`
      : `⚠️ 资源紧张，回收 ${reclaimedSessionIds.length} 个空闲会话`;
  logger.warn(
    `${summary} (${machineId}, 触发: ${triggerLabel}, 空闲阈值 ${minIdleMs}ms): ${reclaimedSessionIds.join(', ')}，跳过 ${skipped} 个`
  );

  const { SessionModel } = await import('../models/session/index.js');
  const { settleExpiredSession } = await import('./session-timeout.service.js');

  for (const sessionId of reclaimedSessionIds) {
    try {
      const session = await SessionModel.findById(sessionId);
      if (!session) {
        logger.warn(`回收的会话在库里不存在，跳过结算 (${machineId}, ${sessionId})`);
        continue;
      }
      // 浏览器已经被机器端关了，不再通知关一次
      await settleExpiredSession(
        { id: session.id, user_id: session.user_id, machine_id: session.machine_id },
        { notifyMachine: false, reason: 'resource_pressure' }
      );
    } catch (error: unknown) {
      // 单个会话结算失败不影响其它会话
      logger.error(`结算被回收的空闲会话失败 (${machineId}, ${sessionId}):`, error);
    }
  }

  return { machineId, reclaimedSessionIds, skipped };
}

/**
 * 并发槽全满时：挑一台已满的机器回收 1 个空闲会话，腾位置给新会话。
 * @returns 回收掉的会话 id（没有可回收的返回空数组）；任何情况下不抛
 */
export async function reclaimIdleSessionForCapacity(overrides: ReclaimOverrides = {}): Promise<string[]> {
  if (!isReclaimEnabled()) {
    return [];
  }

  try {
    const fullMachineIds = await MachineModel.findFullMachineIds();
    // 冷却中的机器反正启动不了，在它上面腾位置没有意义
    const trippedIds = new Set(machineBreaker.getTrippedMachineIds());

    for (const machineId of fullMachineIds) {
      if (trippedIds.has(machineId)) {
        continue;
      }
      const result = await reclaimIdleSessionsOnMachine(machineId, { maxCount: 1, trigger: 'capacity' }, overrides);
      if (result.reclaimedSessionIds.length > 0) {
        return result.reclaimedSessionIds;
      }
    }
    return [];
  } catch (error: unknown) {
    logger.error('并发槽已满时回收空闲会话失败:', error);
    return [];
  }
}

/** 每台机器的连续过载心跳数 */
const overloadStreaks = new Map<string, number>();
/** 正在回收中的机器：同一台机器不能并发回收（RPC 最多要等 30 秒） */
const inFlightMachines = new Set<string>();

export interface HeartbeatOverloadResult {
  /** 本条心跳的指标是否超过阈值（与回收开关无关） */
  overloaded: boolean;
  /** 过载原因，如 `cpu 96%, memory 93.2%`；没过载为空串 */
  reason: string;
}

/**
 * 收到心跳时调用：机器连续过载 → 每条心跳回收 1 个空闲最久的会话。
 * 全程不抛错。返回本条心跳是否过载（容量汇总日志用）。
 */
export async function handleHeartbeatOverload(
  machineId: string,
  heartbeat: { cpu_usage: number; memory_usage: number },
  overrides: ReclaimOverrides = {}
): Promise<HeartbeatOverloadResult> {
  // 心跳的读数是刚到的，直接看数值，不用判断新鲜度
  const overloadReason = describeMetricOverload(heartbeat.cpu_usage, heartbeat.memory_usage);

  if (!overloadReason) {
    overloadStreaks.delete(machineId);
    return { overloaded: false, reason: '' };
  }
  recordOverloadHeartbeat(machineId);

  if (!isReclaimEnabled()) {
    overloadStreaks.delete(machineId);
    return { overloaded: true, reason: overloadReason };
  }

  const streak = (overloadStreaks.get(machineId) ?? 0) + 1;
  overloadStreaks.set(machineId, streak);
  if (streak < OVERLOAD_RECLAIM_CONSECUTIVE_HEARTBEATS) {
    return { overloaded: true, reason: overloadReason };
  }

  if (inFlightMachines.has(machineId)) {
    logger.info(`机器 ${machineId} 上一次空闲会话回收还没结束，跳过本条心跳`);
    return { overloaded: true, reason: overloadReason };
  }

  inFlightMachines.add(machineId);
  try {
    await reclaimIdleSessionsOnMachine(machineId, { maxCount: 1, trigger: 'overload' }, overrides);
  } catch (error: unknown) {
    // reclaimIdleSessionsOnMachine 自己不抛；这里兜底保证心跳路径绝对不会因此失败
    logger.error(`过载回收空闲会话失败 (${machineId}, ${overloadReason}):`, error);
  } finally {
    inFlightMachines.delete(machineId);
  }
  return { overloaded: true, reason: overloadReason };
}

/** 定时闲置回收：单台机器单轮最多回收多少个。设上限是防止空闲口径出问题时一口气杀光整台机器的会话 */
export const IDLE_RECLAIM_SWEEP_MAX_PER_MACHINE = 10;

let sweepTimer: NodeJS.Timeout | null = null;

/**
 * 定时闲置回收的一轮扫描（忘记 release 的会话兜底）：对所有已连接机器执行 ReclaimIdleSessions，
 * 回收「连接着但一直没有任何客户端消息」超过 IDLE_RECLAIM_SWEEP_MIN_MS 的会话。
 * 与按需触发（并发槽满 / 过载心跳）互补：闲置浏览器不耗 CPU，纯内存堆积够不着那些触发条件
 * （2026-12-30 jkj 上 chromium 堆到 135 个把整机拖瘫痪，这个扫描就是堵这个口子）。
 * 全程不抛错；返回每台机器的回收结果。
 */
export async function runIdleReclaimSweep(overrides: ReclaimOverrides = {}): Promise<ReclaimResult[]> {
  let machineIds: string[] = [];
  try {
    // 动态 import：machine-grpc/index.ts 在 import 时就加载 proto 并创建连接管理器
    const { connectionManager } = await import('./machine-grpc/index.js');
    machineIds = connectionManager.getAllConnectedMachines();
  } catch (error: unknown) {
    logger.error('定时闲置回收：获取已连接机器列表失败，本轮跳过:', error);
    return [];
  }

  // 阈值用定时扫描自己的（默认 20 分钟），不跟压力回收的 5 分钟混用
  const sweepOverrides: ReclaimOverrides = { minIdleMs: env.IDLE_RECLAIM_SWEEP_MIN_MS, ...overrides };

  const results: ReclaimResult[] = [];
  for (const machineId of machineIds) {
    // 同一台机器不能并发回收（RPC 最多要等 30 秒）：过载路径正在回收时本轮先跳过它
    if (inFlightMachines.has(machineId)) {
      logger.info(`定时闲置回收跳过 ${machineId}：上一次回收还没结束`);
      continue;
    }
    inFlightMachines.add(machineId);
    try {
      results.push(
        await reclaimIdleSessionsOnMachine(
          machineId,
          { maxCount: IDLE_RECLAIM_SWEEP_MAX_PER_MACHINE, trigger: 'periodic' },
          sweepOverrides
        )
      );
    } finally {
      inFlightMachines.delete(machineId);
    }
  }
  return results;
}

/** 启动定时闲置回收。功能关闭（IDLE_RECLAIM_SWEEP_ENABLED=false）时返回 null，等于不启动 */
export function startPeriodicIdleReclaim(): NodeJS.Timeout | null {
  if (env.IDLE_RECLAIM_SWEEP_ENABLED === 'false') {
    logger.info('定时闲置回收已关闭 (IDLE_RECLAIM_SWEEP_ENABLED=false)');
    return null;
  }
  if (sweepTimer) {
    return sweepTimer;
  }
  sweepTimer = setInterval(() => {
    // runIdleReclaimSweep 自己不抛，这里再兜一层保证计时器链路绝对不被打断
    void runIdleReclaimSweep().catch((error: unknown) => {
      logger.error('定时闲置回收扫描失败:', error);
    });
  }, env.IDLE_RECLAIM_SWEEP_INTERVAL_MS);
  logger.info(
    `✅ 定时闲置回收已启动: 每 ${env.IDLE_RECLAIM_SWEEP_INTERVAL_MS}ms 扫一遍已连接机器，回收空闲 ≥ ${env.IDLE_RECLAIM_SWEEP_MIN_MS}ms 的会话，单机单轮最多 ${IDLE_RECLAIM_SWEEP_MAX_PER_MACHINE} 个`
  );
  return sweepTimer;
}

/** 停止定时闲置回收（应用关停时调用；没启动过或已停止时是空操作） */
export function stopPeriodicIdleReclaim(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}

/** 仅供测试：清空「连续过载」计数和在途标记 */
export function resetReclaimState(): void {
  overloadStreaks.clear();
  inFlightMachines.clear();
}
