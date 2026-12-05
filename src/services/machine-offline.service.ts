/**
 * 机器离线时的会话处理
 *
 * 统一入口：gRPC 连接断开（ConnectionPool.remove）、心跳超时（checkMachineStatus）、
 * 强制状态核对（forceCheckAllMachines）都走这里，避免各处各写一套结算逻辑
 * （历史上心跳超时路径在 markError 之后又 deductCredits 一次，造成重复扣点）。
 *
 * 结算规则：
 * - 以数据库为准，只处理 created / connected 的会话，历史会话不动。
 * - 每个会话只调一次 SessionModel.markDisconnected（带终态守卫的事务结算：
 *   扣点、点数不足扣到 0、credit_history、instance_count 递减都在里面），
 *   这里不再额外 deductCredits / decrementInstanceCount。
 */
import { SessionStatus, WebhookEventType } from '@shared/types/index.js';
import { logger } from '@shared/utils/logger.js';

/** 同一台机器的离线处理同一时刻只跑一份，避免并发调用重复发 webhook */
const inFlight = new Map<string, Promise<number>>();

/**
 * 处理离线机器上的活跃会话：逐个结算为 error 状态并发送 SESSION_ERROR webhook。
 *
 * @param machineId 离线的机器 ID
 * @param reason   离线原因，写入会话的 error_message 和 webhook payload
 * @returns 本次调用实际结算成功的会话数（复用进行中的处理时返回 0）
 */
export async function handleMachineOfflineSessions(machineId: string, reason: string): Promise<number> {
  const running = inFlight.get(machineId);
  if (running) {
    logger.warn(`机器 ${machineId} 的离线会话处理正在进行中，跳过重复触发`);
    await running.catch(() => undefined);
    return 0;
  }

  const task = (async (): Promise<number> => {
    // 动态 import，避免 service 之间的循环依赖
    const { SessionModel } = await import('../models/session/index.js');
    const { memoryStore } = await import('./memory-store.service.js');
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

export default {
  handleMachineOfflineSessions,
};
