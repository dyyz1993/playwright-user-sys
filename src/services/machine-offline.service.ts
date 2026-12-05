/**
 * 机器离线时的会话处理
 *
 * 统一入口：gRPC 连接断开（ConnectionPool.remove）、心跳超时（checkMachineStatus）、
 * 强制状态核对（forceCheckAllMachines）都走这里，避免各处各写一套结算逻辑
 * （历史上心跳超时路径在 markError 之后又 deductCredits 一次，造成重复扣点）。
 *
 * 结算规则：
 * - 先给机器留一个重连窗口（RECONNECT_GRACE_MS）：管理端重启后机器几秒内就会重连，网络抖动、
 *   僵尸流重连也都在窗口内完成。窗口内不结算，窗口过后机器仍没连上才结算——
 *   否则每次管理端重启，所有机器上的活会话都会被结算掉。
 * - 以数据库为准，只处理 created / connected 的会话，历史会话不动。
 * - 每个会话只调一次 SessionModel.markDisconnected（带终态守卫的事务结算：
 *   扣点、点数不足扣到 0、credit_history、instance_count 递减都在里面），
 *   这里不再额外 deductCredits / decrementInstanceCount。
 */
import { SessionStatus, WebhookEventType } from '@shared/types/index.js';
import { logger } from '@shared/utils/logger.js';
import { memoryStore } from './memory-store.service.js';

/** 机器掉线后给重连留的窗口；真正宕机的机器最多晚这么久被结算 */
export const RECONNECT_GRACE_MS = 90000;

/** 同一台机器的离线处理同一时刻只跑一份，避免并发调用重复发 webhook */
const inFlight = new Map<string, Promise<number>>();
/** 已排期的延迟结算（按机器） */
const deferredTimers = new Map<string, NodeJS.Timeout>();

/**
 * 模块加载时刻。管理端刚启动、内存里还没有某台机器的心跳记录时，
 * 以它为起点给一个完整的重连窗口
 */
let graceAnchor = Date.now();

/**
 * 机器最近是否还有心跳、还可能只是瞬时断线。
 * 以「模块加载时刻」和「该机器最后一次心跳」中较晚的一个为起点：
 * 管理端刚启动时内存里的机器来自数据库（last_seen 可能已经很久），同样要给一个完整的重连窗口
 */
export function mayStillReconnect(machineId: string, now: number = Date.now()): boolean {
  const lastHeartbeat = memoryStore.getMachine(machineId)?.last_heartbeat;
  const anchor = Math.max(graceAnchor, lastHeartbeat ? lastHeartbeat.getTime() : 0);
  return now - anchor < RECONNECT_GRACE_MS;
}

/** 重连窗口过后再结算；期间机器连回来了就什么都不做 */
function scheduleSettlement(machineId: string, reason: string): void {
  if (deferredTimers.has(machineId)) {
    return;
  }

  logger.info(`机器 ${machineId} 掉线，${RECONNECT_GRACE_MS / 1000} 秒内没有重连才结算其上的会话`);

  const timer = setTimeout(async () => {
    deferredTimers.delete(machineId);
    try {
      // 动态 import，避免 service 之间的循环依赖
      const { connectionManager } = await import('./machine-grpc/index.js');
      if (connectionManager.isConnected(machineId)) {
        logger.info(`机器 ${machineId} 在重连窗口内恢复了，其上的会话不受影响`);
        return;
      }
      await handleMachineOfflineSessions(machineId, reason, { force: true });
    } catch (error: unknown) {
      logger.error(`机器 ${machineId} 的延迟离线结算失败:`, error);
    }
  }, RECONNECT_GRACE_MS);
  timer.unref();
  deferredTimers.set(machineId, timer);
}

export interface OfflineOptions {
  /** 跳过重连窗口立即结算（调用方已经确认机器不会回来了，或窗口已过） */
  force?: boolean;
}

/**
 * 处理离线机器上的活跃会话：逐个结算为 error 状态并发送 SESSION_ERROR webhook。
 * 机器最近还有心跳（可能只是瞬时断线）时不立即结算，留一个重连窗口。
 *
 * @param machineId 离线的机器 ID
 * @param reason   离线原因，写入会话的 error_message 和 webhook payload
 * @returns 本次调用实际结算成功的会话数（延后结算或复用进行中的处理时返回 0）
 */
export async function handleMachineOfflineSessions(
  machineId: string,
  reason: string,
  options: OfflineOptions = {}
): Promise<number> {
  if (!options.force && mayStillReconnect(machineId)) {
    scheduleSettlement(machineId, reason);
    return 0;
  }

  const running = inFlight.get(machineId);
  if (running) {
    logger.warn(`机器 ${machineId} 的离线会话处理正在进行中，跳过重复触发`);
    await running.catch(() => undefined);
    return 0;
  }

  const task = (async (): Promise<number> => {
    // 动态 import，避免 service 之间的循环依赖
    const { SessionModel } = await import('../models/session/index.js');
    const { createWebhookEvent } = await import('../utils/webhook.js');

    const activeSessions = await SessionModel.findActiveSessionsByMachineId(machineId);
    logger.info(`机器 ${machineId} 离线，待结算的活跃会话: ${activeSessions.length} 个 (原因: ${reason})`);

    let settledCount = 0;

    for (const session of activeSessions) {
      try {
        const settled = await SessionModel.markDisconnected(session.id, 0, {
          status: SessionStatus.ERROR,
          error: reason,
        });

        if (!settled || settled.status !== SessionStatus.ERROR) {
          logger.info(`会话 ${session.id} 已被其他请求结算 (${settled?.status ?? '不存在'})，跳过 webhook`);
          continue;
        }

        settledCount++;

        // 内存态里有这条会话的话同步为 ERROR
        const memorySession = memoryStore.getSession(session.id);
        if (memorySession) {
          memoryStore.updateSessionStatus({
            ...memorySession,
            status: SessionStatus.ERROR,
            last_activity: new Date(),
          });
        }

        // webhook 失败不影响结算结果
        try {
          await createWebhookEvent(session.user_id, WebhookEventType.SESSION_ERROR, {
            session_id: session.id,
            error: reason,
            error_at: new Date(),
            duration: settled.duration ?? 0,
          });
        } catch (webhookError: unknown) {
          logger.error(`发送会话 ${session.id} 的离线 webhook 失败:`, webhookError);
        }
      } catch (error: unknown) {
        logger.error(`结算机器 ${machineId} 上的会话 ${session.id} 失败:`, error);
      }
    }

    logger.info(`机器 ${machineId} 离线会话处理完成，结算 ${settledCount}/${activeSessions.length} 个`);
    return settledCount;
  })();

  inFlight.set(machineId, task);
  try {
    return await task;
  } finally {
    inFlight.delete(machineId);
  }
}

/** 测试用：清掉排期的延迟结算，并把重连窗口的起点拨到指定时刻（默认现在） */
export function resetOfflineGraceForTests(anchorMs: number = Date.now()): void {
  for (const timer of deferredTimers.values()) {
    clearTimeout(timer);
  }
  deferredTimers.clear();
  graceAnchor = anchorMs;
}

export default {
  handleMachineOfflineSessions,
  mayStillReconnect,
};
