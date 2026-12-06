import { logger } from '@shared/utils/logger.js';
import { SessionStatus } from '@shared/types/index.js';
import type { Heartbeat } from '../shared/types/grpc.js';

/**
 * 把心跳里的「会话最后活动时间」落库到 sessions.last_activity（issue #107）。
 *
 * 这一列一直存在，但生产里全是 NULL：唯一的写入点是 SessionModel.updateLastActivity，而它没有任何调用方
 *（机器端上报的 active 状态只更新 duration / credits_used，见 connection-message-handler 的 active 分支）；
 * 机器端内存里其实一直有每个已连接会话的 connection.lastActivity，只是从没传到管理端。
 * 现在心跳带上 session_last_activity_ms，这里顺手落库，回收决策之外的时刻也能查到「某会话空闲多久」。
 *
 * 写放大控制：每条带会话的心跳只有 1 次 select；只有距库里现值的变化达到 LAST_ACTIVITY_MIN_CHANGE_MS 才写
 *（MySQL datetime 精度到秒、会四舍五入，30 秒足够），要写的一次事务批量写。活跃的会话 30 秒一条心跳几乎不用写，
 * 空闲的会话值不变、更不用写。
 */

/** 距库里现值变化不到这么多毫秒的不写 */
export const LAST_ACTIVITY_MIN_CHANGE_MS = 30000;

/**
 * 把心跳里的 session_last_activity_ms 和 active_session_ids 按下标配对（proto 约定两者同序同长）。
 * 长度不一致时只取能配对的部分；0 / 非法值表示机器端没有这个会话的活动信息，跳过。
 */
export function pairSessionLastActivity(heartbeat: Heartbeat): Array<{ sessionId: string; lastActivityMs: number }> {
  const ids = heartbeat.active_session_ids ?? [];
  const activity = heartbeat.session_last_activity_ms ?? [];
  if (ids.length === 0 || activity.length === 0) {
    return [];
  }
  if (ids.length !== activity.length) {
    logger.warn(
      `心跳的 active_session_ids 与 session_last_activity_ms 长度不一致 (${ids.length} vs ${activity.length})，只处理能配对的部分`
    );
  }
  const pairs: Array<{ sessionId: string; lastActivityMs: number }> = [];
  const count = Math.min(ids.length, activity.length);
  for (let i = 0; i < count; i++) {
    const lastActivityMs = activity[i];
    if (Number.isFinite(lastActivityMs) && lastActivityMs > 0) {
      pairs.push({ sessionId: ids[i], lastActivityMs });
    }
  }
  return pairs;
}

/**
 * 按心跳落库会话最后活动时间。出错只记日志、不抛：这是心跳的附加动作，不能影响指标落库和实例数校正。
 * @returns 实际写入的会话数
 */
export async function syncSessionLastActivity(machineId: string, heartbeat: Heartbeat): Promise<number> {
  const pairs = pairSessionLastActivity(heartbeat);
  if (pairs.length === 0) {
    return 0;
  }

  try {
    const { SessionModel } = await import('../models/session/index.js');
    const rows = await SessionModel.findLastActivityByIds(pairs.map((pair) => pair.sessionId));
    const currentById = new Map(rows.map((row) => [row.id, row]));

    const toWrite: Array<{ id: string; last_activity: Date }> = [];
    for (const { sessionId, lastActivityMs } of pairs) {
      const row = currentById.get(sessionId);
      // 库里没有这个会话（已清理）或已是终态：不动
      if (!row || !isActiveStatus(row.status)) {
        continue;
      }
      const currentMs = row.last_activity ? new Date(row.last_activity).getTime() : NaN;
      // 从没写过（NULL）一定写；否则变化够大才写
      if (Number.isFinite(currentMs) && Math.abs(lastActivityMs - currentMs) < LAST_ACTIVITY_MIN_CHANGE_MS) {
        continue;
      }
      toWrite.push({ id: sessionId, last_activity: new Date(lastActivityMs) });
    }

    const touched = await SessionModel.touchLastActivity(toWrite);
    if (touched > 0) {
      logger.debug(`心跳更新会话最后活动时间 (${machineId}): ${touched} 个`);
    }
    return touched;
  } catch (error: unknown) {
    logger.error(`心跳更新会话最后活动时间失败 (${machineId}):`, error);
    return 0;
  }
}

const TERMINAL_STATUSES: readonly string[] = [
  SessionStatus.DISCONNECTED,
  SessionStatus.ERROR,
  SessionStatus.EXPIRED,
  SessionStatus.COMPLETED,
];

function isActiveStatus(status: string): boolean {
  return !TERMINAL_STATUSES.includes(status);
}
