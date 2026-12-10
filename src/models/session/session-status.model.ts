import { db } from '../../config/database.js';
import { SessionStatus, WebhookEventType } from '@shared/types/index.js';
import { logger } from '@shared/utils/logger.js';
import type { Session } from './types.js';
import { crudMethods } from './session-crud.model.js';
import { calculateCreditsUsed } from '../../shared/utils/credits-calculator.js';
import { settleCloudUsage, markCloudUsageReclaimed } from '../../services/cloud-usage-ledger.service.js';

/** 会话终态：进入后不再重复结算 / 扣费 / 递减机器实例计数 */
const TERMINAL_SESSION_STATUSES: SessionStatus[] = [
  SessionStatus.DISCONNECTED,
  SessionStatus.ERROR,
  SessionStatus.EXPIRED,
  SessionStatus.COMPLETED,
];

/**
 * markExpired 的过期原因 → 流水的结束原因（PR-2b）。
 * 空闲 / 活动超时、兜底清理和远端断开能区分就区分（原样透传）；
 * 其余（resource_pressure / connect_timeout 等）统一 expired。
 */
function endReasonForExpired(reason?: string): string {
  if (
    reason === 'idle_timeout' ||
    reason === 'activity_timeout' ||
    reason === 'swept' ||
    reason === 'remote_disconnected'
  ) {
    return reason;
  }
  return 'expired';
}

export const statusMethods = {
  async markMachineSessionsAsDisconnected(machineId: string): Promise<number> {
    logger.info(`数据库层面：标记机器 ${machineId} 的所有活跃会话为 DISCONNECTED`);
    try {
      const result = await db('sessions')
        .where('machine_id', machineId)
        .whereIn('status', [SessionStatus.CREATED, SessionStatus.CONNECTED])
        .update({
          status: SessionStatus.DISCONNECTED,
          updated_at: new Date(),
        });
      logger.info(`数据库层面：机器 ${machineId} 有 ${result} 个会话被标记为 DISCONNECTED`);
      return result;
    } catch (error: unknown) {
      logger.error(`数据库层面：标记机器 ${machineId} 会话为 DISCONNECTED 时出错:`, error);
      throw error;
    }
  },

  async markConnected(id: string): Promise<Session | null> {
    await db('sessions').where({ id }).update({
      status: SessionStatus.CONNECTED,
      updated_at: new Date(),
    });

    return crudMethods.findById(id);
  },

  /**
   * 结算会话并写入终态。
   *
   * - 不传 options：最终状态为 DISCONNECTED（行为与之前完全一致）。
   * - 传 `{ status: SessionStatus.ERROR }`：最终状态为 ERROR，记录 error_message，不写 disconnected_at；
   *   用于机器离线等异常结束的场景；终态守卫、时长计算、差额扣点、点数不足扣到 0、
   *   credit_history、instance_count 递减都不变。
   * - 传 `{ endReason }`：云端用量流水（PR-2b）的结束原因照抄机器端带来的 reason
   *   （如 remote_disconnected）；不传时按场景给默认值（断开 disconnected / 机器离线 machine_offline）。
   */
  async markDisconnected(
    id: string,
    duration: number,
    options?: { status?: SessionStatus.DISCONNECTED | SessionStatus.ERROR; error?: string; endReason?: string }
  ): Promise<Session | null> {
    const { logger } = await import('@shared/utils/logger.js');

    const finalStatus = options?.status === SessionStatus.ERROR ? SessionStatus.ERROR : SessionStatus.DISCONNECTED;
    const isError = finalStatus === SessionStatus.ERROR;
    const actionLabel = isError ? '标记会话为错误' : '标记会话已断开';
    const usageEndReason = options?.endReason ?? (isError ? 'machine_offline' : 'disconnected');

    await db.transaction(async (trx) => {
      const session = await trx('sessions').where({ id }).first();
      if (!session) {
        logger.error(`${actionLabel}失败: 会话不存在 (${id})`);
        return;
      }

      const initialCreditsUsed = session.credits_used || 0;
      const userId = session.user_id;

      let finalDuration = duration;
      if (finalDuration === 0 && session.start_time) {
        const now = new Date();
        const rawSession = await trx('sessions').where({ id }).select('start_time').first();
        const rawStartTime = rawSession?.start_time;

        if (rawStartTime && typeof rawStartTime === 'string') {
          const startTime = new Date(rawStartTime.replace(' ', 'T') + '.000Z');
          finalDuration = Math.ceil((now.getTime() - startTime.getTime()) / 1000);
          logger.info(
            `根据开始时间计算持续时间 (${id}): 原始时间=${rawStartTime}, 当前时间=${now.toISOString()}, 持续时间=${finalDuration}秒`
          );
        } else {
          const startTime = new Date(session.start_time);
          finalDuration = Math.ceil((now.getTime() - startTime.getTime()) / 1000);
          logger.info(`降级处理：使用 Date 对象计算持续时间 (${id}): 持续时间=${finalDuration}秒`);
        }
      }

      if (finalDuration < 0) {
        finalDuration = 0;
        logger.warn(`持续时间为负数，重置为0 (${id})`);
      }

      // 已记录的消耗只增不减：点数监控按会话墙钟把 duration / credits_used 记在会话行上，
      // 而客户端断开时机器上报的是"客户端累计附着时长"，通常更短。以前直接覆盖会把值改小，
      // 客户端在保活期内重连后监控按墙钟把差额再扣一遍，同一段时间收两次钱。
      // 时长合并因此是三档取最大，机器上报值、已记录值、墙钟任何一个更大都不回退：
      // 墙钟这一档兜的是"两个记账来源都落后于真实经过的时间"——机器上报的是附着时长、
      // 点数监控按轮询间隔记账（实测 35 秒的会话两个值都只记到 12 秒，落库少扣点）；
      // 墙钟用本事务里刚取的 now（同一时刻也写进 end_time），最接近真实
      const recordedDuration = session.duration || 0;
      if (recordedDuration > finalDuration) {
        logger.info(`保留已记录的较长持续时间 (${id}): 已记录 ${recordedDuration}秒 > 本次 ${finalDuration}秒`);
        finalDuration = recordedDuration;
      }

      const now = new Date();
      let wallClock = 0;
      if (session.start_time) {
        let startTime: Date;
        const startTimeValue = session.start_time as Date | string;
        if (typeof startTimeValue === 'string') {
          startTime = new Date(startTimeValue.replace(' ', 'T') + '.000Z');
        } else {
          startTime = new Date(startTimeValue);
        }
        wallClock = Math.floor((now.getTime() - startTime.getTime()) / 1000);
      }
      if (wallClock > finalDuration) {
        logger.info(`墙钟持续时间更长，采用墙钟 (${id}): 墙钟 ${wallClock}秒 > 本次 ${finalDuration}秒`);
        finalDuration = wallClock;
      }

      const creditsUsed = calculateCreditsUsed(finalDuration);

      logger.info(
        `${actionLabel} (${id}): 持续时间=${finalDuration}秒, 消耗点数=${creditsUsed}点, 初始消耗=${initialCreditsUsed}点` +
          (isError ? `, 原因=${options?.error ?? '未提供'}` : '')
      );

      try {
        // 与之前一致：不写 disconnected_at；异常结束时额外记录 error_message
        const statusFields: Record<string, unknown> =
          isError && options?.error !== undefined ? { error_message: options.error } : {};

        const updateResult = await trx('sessions')
          .where({ id })
          .whereNotIn('status', [
            SessionStatus.DISCONNECTED,
            SessionStatus.ERROR,
            SessionStatus.EXPIRED,
            SessionStatus.COMPLETED,
          ])
          .update({
            status: finalStatus,
            end_time: now,
            duration: finalDuration,
            credits_used: creditsUsed,
            updated_at: new Date(),
            ...statusFields,
          });

        const rowsAffected = Array.isArray(updateResult) ? updateResult[0] : updateResult;

        if (rowsAffected === 0) {
          logger.info(`会话已是终态或已被其他请求更新 (${id}), 跳过后续扣费`);
          return;
        }

        logger.info(`数据库更新成功 (${id}), 影响行数: ${rowsAffected}`);

        if (session.machine_id) {
          await trx('machines')
            .where({ id: session.machine_id })
            .update({
              instance_count: trx.raw('CASE WHEN instance_count > 0 THEN instance_count - 1 ELSE 0 END'),
              updated_at: new Date(),
            });
          logger.info(`已递减机器实例计数 (${session.machine_id}), 会话: ${id}`);
        }

        // 云端用量流水（PR-2b）：机器离线统一结算（status: ERROR）记 machine_offline，普通断开记 disconnected；
        // 同一事务里关记录，幂等（WHERE ended_at IS NULL），只对有流水的会话生效
        if (session.backend_type === 'remote') {
          await settleCloudUsage(id, usageEndReason, { trx, now: new Date() });
        }

        const creditsToDeduct = Math.max(0, creditsUsed - initialCreditsUsed);

        if (creditsToDeduct > 0) {
          try {
            const affectedRows = await trx('users')
              .where({ id: userId })
              .where('credits', '>=', creditsToDeduct)
              .decrement('credits', creditsToDeduct);

            if (affectedRows === 0) {
              await trx('users').where({ id: userId }).update({ credits: 0, updated_at: new Date() });
            }

            const userAfter = await trx('users').where({ id: userId }).first();
            const balanceAfter = userAfter ? userAfter.credits : 0;

            logger.info(
              `🔴 扣除点数: ${creditsToDeduct} 点, 用户 ${userId} (初始${initialCreditsUsed} -> ${creditsUsed}), 剩余 ${balanceAfter}`
            );

            const { CreditHistoryModel } = await import('../credit-history.model.js');
            await CreditHistoryModel.create(
              {
                user_id: userId,
                amount: creditsToDeduct,
                action: 'use',
                balance_after: balanceAfter,
                description: isError
                  ? `Session ended with error: ${id.substring(0, 8)}... (${finalDuration}s) - ${options?.error ?? 'unknown'}`
                  : `Session usage: ${id.substring(0, 8)}... (${finalDuration}s)`,
                metadata: { session_id: id, duration: finalDuration },
              },
              trx
            );
            logger.info(`✅ 创建积分历史记录: 用户 ${userId}, 扣除 ${creditsToDeduct} 点, 剩余 ${balanceAfter} 点`);
          } catch (error: unknown) {
            logger.error(`扣除用户 ${userId} 的点数失败:`, error);
            throw error;
          }
        } else {
          logger.info(`无需额外扣费 (${id}), credits_used 未增加`);
        }
      } catch (error: unknown) {
        logger.error(`${actionLabel}失败 (${id}):`, error);
        throw error;
      }
    });

    return crudMethods.findById(id);
  },

  /**
   * 会话刚被按「客户端断开」结算（disconnected），随后机器端报告它其实是被回收的（closed + 回收原因）：
   * 机器端回收时会关浏览器，客户端连接会先断，disconnected 可能先到一步（端到端实测）。
   * 这里只把结果改成「已过期 + 原因」，计费、时长、机器实例计数都保持断开结算时的值（那一步已经做过）；
   * 云端用量流水（PR-2b）已经按 disconnected 关掉的，也只把 end_reason 跟着改成回收原因（时长和钱不动）。
   * 只对 status = disconnected 的行生效：返回更新后的会话；已被别的流程改走或不存在时返回 null
   * （返回 null 时流水也不会被改——重复上报在这里被挡住）。
   */
  async markReclaimedAfterDisconnect(id: string, reason: string): Promise<Session | null> {
    const updateResult = await db('sessions')
      .where({ id, status: SessionStatus.DISCONNECTED })
      .update({ status: SessionStatus.EXPIRED, error_message: reason, updated_at: new Date() });

    const rowsAffected = Array.isArray(updateResult) ? updateResult[0] : updateResult;
    if (!(rowsAffected > 0)) {
      return null;
    }

    const session = await crudMethods.findById(id);
    if (session?.backend_type === 'remote') {
      await markCloudUsageReclaimed(id, reason);
    }
    return session;
  },

  /**
   * 把会话结算为 expired（事务内改状态、递减机器实例计数、按差额扣点）。
   *
   * 返回结算后的会话；**这次没有真的结算时返回 null**（会话不存在、已是终态、或被别的流程抢先一步）。
   * 调用方要靠它决定发不发事件：不能改成「读回来是 expired 就算结算过」——重复上报时读到的
   * 是上一次结算的结果，那样同一个会话的事件会发两遍（提前回收的流消息和 RPC 响应各上报一次）。
   *
   * @param reason 过期原因（如 resource_pressure / connect_timeout）。传了才写 error_message，
   *   给用户 / 管理员看「为什么过期」；不传时行为与之前完全一致
   */
  async markExpired(id: string, duration: number, reason?: string): Promise<Session | null> {
    const { logger } = await import('@shared/utils/logger.js');

    const session = await crudMethods.findById(id);
    if (!session) return null;

    const previousCreditsUsed = session.credits_used || 0;

    let finalDuration = duration;
    if (duration === 0 && session.start_time) {
      const now = new Date();
      let startTime: Date;
      const startTimeValue = session.start_time as Date | string;
      if (typeof startTimeValue === 'string') {
        startTime = new Date(startTimeValue.replace(' ', 'T') + '.000Z');
      } else {
        startTime = new Date(startTimeValue);
      }
      finalDuration = Math.ceil((now.getTime() - startTime.getTime()) / 1000);
      logger.info(
        `根据开始时间计算持续时间 (${id}): 开始时间=${session.start_time}, 当前时间=${now.toISOString()}, 持续时间=${finalDuration}秒`
      );
    }

    if (finalDuration < 0) {
      logger.warn(`持续时间为负数 (${finalDuration}秒)，重置为0`);
      finalDuration = 0;
    }

    const creditsUsed = calculateCreditsUsed(finalDuration);

    logger.info(
      `标记会话已过期 (${id}): 持续时间=${finalDuration}秒, 消耗点数=${creditsUsed}点, 初始消耗=${previousCreditsUsed}点`
    );

    // 使用事务确保状态更新和积分扣减的原子性。
    // 事务的返回值 = 这次有没有真的结算：守卫拦下或一行没改都算没有，外层据此返回 null
    const settled = await db.transaction(async (trx) => {
      const current = await trx('sessions').where({ id }).first();
      if (!current) {
        logger.error(`标记会话已过期失败: 会话不存在 (${id})`);
        return false;
      }

      // 终态守卫：已是终态的会话不重复结算、不重复扣费
      if (TERMINAL_SESSION_STATUSES.includes(current.status)) {
        logger.info(`会话已是终态 (${current.status})，跳过过期结算 (${id})`);
        return false;
      }

      try {
        const updateResult = await trx('sessions')
          .where({ id })
          .whereNotIn('status', TERMINAL_SESSION_STATUSES)
          .update({
            status: SessionStatus.EXPIRED,
            end_time: new Date(),
            duration: finalDuration,
            credits_used: creditsUsed,
            updated_at: new Date(),
            // 只在传了原因时写：不传不能把已有的 error_message 抹成 null
            ...(reason !== undefined ? { error_message: reason } : {}),
          });

        const rowsAffected = Array.isArray(updateResult) ? updateResult[0] : updateResult;

        if (rowsAffected === 0) {
          logger.info(`会话已是终态或已被其他请求更新 (${id}), 跳过后续扣费`);
          return false;
        }

        logger.info(`数据库更新成功 (${id}), 影响行数: ${rowsAffected}`);

        if (current.machine_id) {
          await trx('machines')
            .where({ id: current.machine_id })
            .update({
              instance_count: trx.raw('CASE WHEN instance_count > 0 THEN instance_count - 1 ELSE 0 END'),
              updated_at: new Date(),
            });
          logger.info(`已递减机器实例计数 (${current.machine_id}), 会话: ${id}`);
        }

        // 云端用量流水（PR-2b）：空闲 / 活动超时记 idle_timeout / activity_timeout，兜底清理记 swept，
        // 其它过期原因统一 expired；同一事务里关记录，幂等
        if (current.backend_type === 'remote') {
          await settleCloudUsage(id, endReasonForExpired(reason), { trx, now: new Date() });
        }

        const creditsToDeduct = Math.max(0, creditsUsed - (current.credits_used || 0));

        if (creditsToDeduct > 0) {
          try {
            const affectedRows = await trx('users')
              .where({ id: current.user_id })
              .where('credits', '>=', creditsToDeduct)
              .decrement('credits', creditsToDeduct);

            // 点数不足时扣到 0，不抛错，保证会话能进入终态
            if (affectedRows === 0) {
              await trx('users').where({ id: current.user_id }).update({ credits: 0, updated_at: new Date() });
            }

            const userAfter = await trx('users').where({ id: current.user_id }).first();
            const balanceAfter = userAfter ? userAfter.credits : 0;

            logger.info(
              `🔴 扣除点数: ${creditsToDeduct} 点, 用户 ${current.user_id} (初始${previousCreditsUsed} -> ${creditsUsed}), 剩余 ${balanceAfter}`
            );

            const { CreditHistoryModel } = await import('../credit-history.model.js');
            await CreditHistoryModel.create(
              {
                user_id: current.user_id,
                amount: creditsToDeduct,
                action: 'use',
                balance_after: balanceAfter,
                description: `Session usage: ${id.substring(0, 8)}... (${finalDuration}s)`,
                metadata: { session_id: id, duration: finalDuration },
              },
              trx
            );
            logger.info(
              `✅ 创建积分历史记录: 用户 ${current.user_id}, 扣除 ${creditsToDeduct} 点, 剩余 ${balanceAfter} 点`
            );
          } catch (error: unknown) {
            logger.error(`扣除用户 ${current.user_id} 的点数失败:`, error);
            throw error;
          }
        } else {
          logger.info(`无需额外扣费 (${id}), credits_used 未增加`);
        }

        return true;
      } catch (error: unknown) {
        logger.error(`标记会话已过期失败 (${id}):`, error);
        throw error;
      }
    });

    if (!settled) {
      return null;
    }

    const updatedSession = await crudMethods.findById(id);

    return updatedSession;
  },

  async markError(id: string, duration: number = 0): Promise<Session | null> {
    const { logger } = await import('@shared/utils/logger.js');

    const session = await crudMethods.findById(id);
    if (!session) return null;

    const previousCreditsUsed = session.credits_used || 0;

    let finalDuration = duration;
    if (duration === 0 && session.start_time) {
      const now = new Date();
      let startTime: Date;
      const startTimeValue = session.start_time as Date | string;
      if (typeof startTimeValue === 'string') {
        startTime = new Date(startTimeValue.replace(' ', 'T') + '.000Z');
      } else {
        startTime = new Date(startTimeValue);
      }
      finalDuration = Math.ceil((now.getTime() - startTime.getTime()) / 1000);
      logger.info(
        `根据开始时间计算持续时间 (${id}): 开始时间=${session.start_time}, 当前时间=${now.toISOString()}, 持续时间=${finalDuration}秒`
      );
    }

    if (finalDuration < 0) {
      logger.warn(`持续时间为负数 (${finalDuration}秒)，重置为0`);
      finalDuration = 0;
    }

    const creditsUsed = calculateCreditsUsed(finalDuration);

    logger.info(
      `标记会话错误 (${id}): 持续时间=${finalDuration}秒, 消耗点数=${creditsUsed}点, 初始消耗=${previousCreditsUsed}点`
    );

    // 使用事务确保状态更新和积分扣减的原子性
    await db.transaction(async (trx) => {
      await trx('sessions').where({ id }).update({
        status: SessionStatus.ERROR,
        end_time: new Date(),
        duration: finalDuration,
        credits_used: creditsUsed,
        updated_at: new Date(),
      });

      if (creditsUsed > previousCreditsUsed) {
        const creditsToDeduct = creditsUsed - previousCreditsUsed;
        const { UserModel } = await import('../user.model.js');
        await UserModel.deductCredits(session.user_id, creditsToDeduct, trx);
      }
    });

    const updatedSession = await crudMethods.findById(id);

    return updatedSession;
  },

  async checkExpiredSessions(timeoutMs: number): Promise<number> {
    try {
      const now = new Date();
      const timeoutDate = new Date(now.getTime() - timeoutMs);

      const expiredSessions = await db.transaction(async (trx) =>
        trx('sessions')
          .whereIn('status', [SessionStatus.CREATED, SessionStatus.CONNECTED])
          .where('start_time', '<', timeoutDate)
          .forUpdate()
      );

      logger.info(`找到 ${expiredSessions.length} 个超时会话`);

      if (expiredSessions.length > 0) {
        for (const session of expiredSessions) {
          let startTime: Date;
          if (typeof session.start_time === 'string') {
            startTime = new Date(session.start_time.replace(' ', 'T') + '.000Z');
          } else {
            startTime = new Date(session.start_time);
          }
          const duration = Math.floor((now.getTime() - startTime.getTime()) / 1000);

          await this.markExpired(session.id, duration);
          logger.info(`标记会话过期: ${session.id}, 持续时间: ${duration} 秒`);

          const minutes = Math.ceil(duration / 60);
          try {
            const { UserModel } = await import('../user.model.js');
            await UserModel.deductCredits(session.user_id, minutes);
            logger.info(`已扣除用户 ${session.user_id} 的点数: ${minutes} 点 (超时会话 ${session.id})`);

            const { createWebhookEvent } = await import('../../utils/webhook.js');
            await createWebhookEvent(session.user_id, WebhookEventType.SESSION_EXPIRED, {
              session_id: session.id,
              duration,
              expired_at: now,
            });
          } catch (error: unknown) {
            logger.error(`扣除点数失败 (超时会话 ${session.id}):`, error);
          }
        }
      }

      return expiredSessions.length;
    } catch (error: unknown) {
      logger.error('检查超时会话失败:', error);
      return 0;
    }
  },
};
