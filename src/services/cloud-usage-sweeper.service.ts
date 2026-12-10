import { db } from '../config/database.js';
import { SessionStatus } from '@shared/types/index.js';
import { logger } from '@shared/utils/logger.js';
import { getLastActiveSessionIds } from './machine-heartbeat-tracker.service.js';

/**
 * 云端会话的兜底清理（PR-2b）：每 10 分钟一次，找「落点是云端网关、状态还不是终态、
 * 结束时间为空、开始时间早于 60 分钟前、且机器端心跳的活跃会话列表里没有它」的会话，
 * 按现有的超时结算路径结算（原因 swept），流水的结束原因同样记 swept。
 *
 * 正常情况下心跳对账（3 分钟宽限期）或机器上报早就把会话结掉了；这里兜的是
 * 心跳彻底停了 / 机器端从不上报列表的角落情况。任何一步出错只打日志，不影响别的会话。
 */

/** 这些终态的会话不需要清理 */
const SWEEP_SKIP_STATUSES: SessionStatus[] = [
  SessionStatus.DISCONNECTED,
  SessionStatus.ERROR,
  SessionStatus.EXPIRED,
  SessionStatus.COMPLETED,
];

export interface SweepOptions {
  now?: Date;
  /** 会话开始时间早于这个毫秒数才算候选（默认 60 分钟） */
  staleMs?: number;
}

/**
 * 扫一遍并结算过期的云端会话。
 * @returns 本次结算成功的会话数
 */
export async function sweepStaleRemoteSessions(options: SweepOptions = {}): Promise<number> {
  const now = options.now ?? new Date();
  const staleMs = options.staleMs ?? 60 * 60 * 1000;
  const threshold = new Date(now.getTime() - staleMs);

  const candidates = await db('sessions')
    .where('backend_type', 'remote')
    .whereNotIn('status', SWEEP_SKIP_STATUSES)
    .whereNull('end_time')
    .where('start_time', '<', threshold)
    .select('id', 'user_id', 'machine_id');

  if (candidates.length === 0) {
    return 0;
  }

  logger.info(`云端会话兜底清理: ${candidates.length} 个候选（开始时间早于 ${threshold.toISOString()}）`);

  let swept = 0;
  for (const session of candidates) {
    try {
      // 拿不到这台机器最近一次心跳的活跃列表（管理端刚重启、还没收到心跳）→ 跳过：
      // 此时无法确认机器上没有这个浏览器，贸然按 swept 结算且不通知机器，浏览器就成了
      // 没人管的远端会话（继续计费，用户之后释放时 releaseSession 看到已是终态也不会再关它）。
      // 列表已知（含空列表）且不含它才清。
      const activeIds = session.machine_id ? getLastActiveSessionIds(session.machine_id) : undefined;
      if (!activeIds) {
        logger.info(
          `云端会话兜底清理: ${session.id} 跳过（机器 ${session.machine_id ?? '-'} 的心跳活跃列表未知，等下轮或心跳对账确认）`
        );
        continue;
      }
      if (activeIds.includes(session.id)) {
        continue;
      }

      const { settleExpiredSession } = await import('./session-timeout.service.js');
      const settled = await settleExpiredSession(
        { id: session.id, user_id: session.user_id, machine_id: session.machine_id },
        { duration: 0, notifyMachine: false, reason: 'swept' }
      );
      if (settled) {
        swept++;
        logger.info(`云端会话兜底清理: ${session.id} 已按超时结算（原因 swept）`);
      }
    } catch (error: unknown) {
      logger.error(`云端会话兜底清理失败 (${session.id}):`, error);
    }
  }

  return swept;
}

/** 启动兜底清理定时任务（默认每 10 分钟一次） */
export function startCloudUsageSweeper(intervalMs: number = 10 * 60 * 1000): NodeJS.Timeout {
  const timer = setInterval(() => {
    sweepStaleRemoteSessions().catch((error: unknown) => {
      logger.error('云端会话兜底清理定时任务失败:', error);
    });
  }, intervalMs);
  logger.info(`✅ 云端会话兜底清理服务已启动，检查间隔: ${intervalMs / 1000}秒`);
  return timer;
}

export function stopCloudUsageSweeper(timer: NodeJS.Timeout): void {
  clearInterval(timer);
}
