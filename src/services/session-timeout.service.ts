import { db } from '../config/database.js';
import { env } from '../config/env.js';
import { SessionModel } from '../models/session/index.js';
import { SessionStatus, WebhookEventType } from '@shared/types/index.js';
import { createWebhookEvent } from '../utils/webhook.js';
import { logger } from '@shared/utils/logger.js';
import { connectionManager } from './machine-grpc/index.js';

/** 默认值在模块加载时从 env 读一次；函数接受显式 options 便于测试 */
const DEFAULT_CONNECT_TIMEOUT_MS = env.SESSION_CONNECT_TIMEOUT_MS;
/**
 * 对账宽限期（3 分钟）：会话创建后浏览器可能还在启动（管理端 launchBrowser 的 deadline 是 30 秒，重负载下更久），
 * 此时机器的 active_session_ids 里还没有它；宽限期必须远大于启动最长时限，又不超过接入超时（默认 5 分钟）
 */
const DEFAULT_RECONCILE_GRACE_MS = 180000;

export interface ExpireOptions {
  /** 超时毫秒数，0 表示关闭过期 */
  timeoutMs?: number;
  now?: Date;
}

export interface ReconcileOptions {
  now?: Date;
  graceMs?: number;
}

export interface SettleExpiredOptions {
  /** 结算使用的持续时间（秒）；默认 0，表示按 start_time 推算 */
  duration?: number;
  now?: Date;
  /** 是否通知机器关闭浏览器（默认 true）。机器端已自行关闭的场景传 false，避免重复关闭 */
  notifyMachine?: boolean;
}

/**
 * 把一个「创建后从未接入」的会话按过期结算（巡检与机器端上报 closed 共用，保证两条路径结果一致）：
 * - 结算（状态 / 点数 / credit_history / 机器 instance_count）由 SessionModel.markExpired 完成，已是终态则不动
 * - 可选 best-effort 通知机器关闭浏览器，释放并发槽
 * - 发送 SESSION_EXPIRED webhook
 *
 * @returns 本次是否真的结算成了 expired
 */
export async function settleExpiredSession(
  session: { id: string; user_id: number; machine_id: string | null },
  options: SettleExpiredOptions = {}
): Promise<boolean> {
  const now = options.now ?? new Date();

  const settled = await SessionModel.markExpired(session.id, options.duration ?? 0);

  // 并发下已被其他流程结算为别的终态：不重复发事件
  if (!settled || settled.status !== SessionStatus.EXPIRED) {
    logger.info(`会话已被其他流程结算，跳过 (${session.id}), 当前状态: ${settled?.status ?? '不存在'}`);
    return false;
  }

  if (options.notifyMachine !== false && session.machine_id && connectionManager.isConnected(session.machine_id)) {
    try {
      await connectionManager.closeBrowser(session.machine_id, session.id);
      logger.info(`已通知机器关闭超时未接入会话的浏览器 (${session.id})`);
    } catch (error: unknown) {
      logger.warn(`通知机器关闭超时会话浏览器失败 (${session.id}):`, error);
    }
  }

  await createWebhookEvent(session.user_id, WebhookEventType.SESSION_EXPIRED, {
    session_id: session.id,
    duration: settled.duration ?? 0,
    expired_at: now,
  });

  return true;
}

/**
 * 把「创建后超过 timeoutMs 仍从未接入」的会话（status = created）结算为 expired
 * 逐条调用 settleExpiredSession（结算 + 通知机器 + webhook）
 *
 * @returns 本次成功结算为 expired 的会话数
 */
export async function expireUnconnectedSessions(options: ExpireOptions = {}): Promise<number> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  if (timeoutMs <= 0) {
    return 0;
  }

  const now = options.now ?? new Date();
  const threshold = new Date(now.getTime() - timeoutMs);

  const sessions = await db('sessions')
    .where('status', SessionStatus.CREATED)
    .where('created_at', '<', threshold)
    .select('id', 'user_id', 'machine_id', 'start_time', 'created_at');

  let expiredCount = 0;

  for (const session of sessions) {
    try {
      const settleOptions: SettleExpiredOptions = { now };
      if (toEpochMs(session.start_time) === null) {
        // 行里没有 start_time（启动成功后还没来得及写）：按创建时间算已占用时长，
        // 否则 markExpired 推算不出来，会把时长和点数记成 0
        const createdAtMs = toEpochMs(session.created_at);
        if (createdAtMs !== null) {
          settleOptions.duration = Math.max(0, Math.floor((now.getTime() - createdAtMs) / 1000));
        }
      }
      if (await settleExpiredSession(session, settleOptions)) {
        expiredCount++;
      }
    } catch (error: unknown) {
      logger.error(`结算超时未接入会话失败 (${session.id}):`, error);
    }
  }

  if (expiredCount > 0) {
    logger.info(`✅ 已结算 ${expiredCount} 个创建后超时未接入的会话`);
  }

  return expiredCount;
}

/** 库里已是终态、但机器上浏览器还活着的会话：距 updated_at 不足该值先跳过，给正在进行的状态流转留余量 */
const GHOST_SETTLED_GRACE_MS = 30000;
/** 每条心跳每台机器最多关闭的幽灵浏览器数，超过的留给下条心跳 */
const MAX_GHOST_CLOSE_PER_HEARTBEAT = 20;
/** 这些终态的会话在机器上不应再有浏览器 */
const GHOST_SESSION_STATUSES: SessionStatus[] = [SessionStatus.ERROR, SessionStatus.EXPIRED, SessionStatus.COMPLETED];

/**
 * 把库里取出的时间统一成毫秒时间戳再比较。
 * 同一个 datetime 列取出来的形态并不固定：SQLite 下 knex 把 Date 存成毫秒数，经 CURRENT_TIMESTAMP
 * 默认值或手工 SQL 写入的是 'YYYY-MM-DD HH:mm:ss' 文本；MySQL 开了 dateStrings 取出来也是这种文本。
 * 类型对不上时直接比较会整个反掉（文本永远大于数字），所以在这里归一。
 * 不带时区的文本按 UTC 解析，与 markDisconnected 的处理方式一致。
 */
export function toEpochMs(value: unknown): number | null {
  if (typeof value === 'number') {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    if (/^\d+$/.test(value)) {
      return Number(value);
    }
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)
      ? `${value.replace(' ', 'T')}Z`
      : value;
    const parsed = Date.parse(normalized);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/**
 * 对账的另一个方向：关闭「幽灵浏览器」
 * 机器上有、但管理端已不认为是活跃会话的浏览器（机器被误判离线 / 管理端等启动超时把会话标成 error，
 * 但机器上的浏览器没关），会一直占着内存、CPU 和并发槽。
 *
 * 候选 = 机器上报的 id 里，管理端已不认为是活跃会话的浏览器：
 * - 库里行不存在 → 关闭
 * - status 为 error / expired / completed → 关闭（updated_at 距今不足 30 秒的先跳过）
 * - status 为 disconnected → 不动：保活期内可重连的会话，机器到点会自己关，
 *   管理端抢着关会杀掉用户正在重连的会话
 * - status 为 created / connected → 不动，**哪怕它记在别的机器名下**
 * - 其他未知状态 → 不动
 *
 * 是不是幽灵只看会话自己的状态，不按 machine_id 过滤：机器上报的 id 可能属于库里另一台机器名下的
 * 会话（机器换了 machine id；或多个机器端跑在同一进程、共用会话状态，集成测试就是这样）。
 * 以前按 machine_id 过滤，这类行"查不到"被当成幽灵，活会话的浏览器被关掉。
 *
 * 不依赖对账宽限期（宽限期只约束另一个方向的结算）。
 *
 * @returns 本次尝试关闭的幽灵浏览器数
 */
async function closeGhostBrowsers(machineId: string, activeSessionIds: string[], now: Date): Promise<number> {
  if (activeSessionIds.length === 0 || !connectionManager.isConnected(machineId)) {
    return 0;
  }

  const rows = await db('sessions').whereIn('id', activeSessionIds).select('id', 'status', 'updated_at');
  const rowById = new Map(rows.map((row) => [row.id, row]));

  const ghostIds: string[] = [];
  for (const sessionId of activeSessionIds) {
    const row = rowById.get(sessionId);
    if (!row) {
      ghostIds.push(sessionId);
      continue;
    }
    if (!GHOST_SESSION_STATUSES.includes(row.status as SessionStatus)) {
      continue;
    }
    // 刚结算不到 30 秒的先跳过，给正在进行的状态流转留余量；时间形态认不出来的也不动
    const updatedAtMs = toEpochMs(row.updated_at);
    if (updatedAtMs === null || now.getTime() - updatedAtMs < GHOST_SETTLED_GRACE_MS) {
      continue;
    }
    ghostIds.push(sessionId);
  }

  const batch = ghostIds.slice(0, MAX_GHOST_CLOSE_PER_HEARTBEAT);
  if (batch.length === 0) {
    return 0;
  }

  logger.warn(
    `⚠️ 对账：机器 ${machineId} 上发现 ${ghostIds.length} 个幽灵浏览器（管理端已结算但机器未关闭），` +
      `本条心跳关闭 ${batch.length} 个${ghostIds.length > batch.length ? '，其余留给下条心跳' : ''}`
  );

  let attempted = 0;
  for (const sessionId of batch) {
    try {
      await connectionManager.closeBrowser(machineId, sessionId);
      attempted++;
    } catch (error: unknown) {
      logger.warn(`对账：关闭机器 ${machineId} 上的幽灵浏览器失败 (${sessionId}):`, error);
    }
  }

  return attempted;
}

/**
 * 心跳对账（双向）：
 * 1. 库里活跃、机器列表里没有 → 说明浏览器在机器上已消失，按断开结算，避免继续计费和占用并发槽
 *    （受宽限期约束：刚创建、浏览器可能还在启动的会话不结算）
 * 2. 机器列表里有、库里已不是活跃会话 → 幽灵浏览器，通知机器关闭（见 closeGhostBrowsers）
 *
 * 仅当心跳带 active_session_ids（即确定拿到机器真实会话列表）时执行：
 * - active_session_ids 缺失：旧机器端，直接跳过
 * - active_session_ids 为空但 active_sessions > 0：未升级的旧机器端（未带列表），跳过
 *
 * @returns 本次结算为 disconnected 的会话数（不含关闭的幽灵浏览器数）
 */
export async function reconcileMachineSessions(
  machineId: string,
  heartbeat: { active_sessions: number; active_session_ids?: string[] },
  options: ReconcileOptions = {}
): Promise<number> {
  const activeSessionIds = heartbeat.active_session_ids;
  if (!activeSessionIds) {
    return 0;
  }
  if (activeSessionIds.length === 0 && heartbeat.active_sessions > 0) {
    return 0;
  }

  const graceMs = options.graceMs ?? DEFAULT_RECONCILE_GRACE_MS;
  const now = options.now ?? new Date();
  const threshold = new Date(now.getTime() - graceMs);

  // 方向 2：先关幽灵浏览器，释放并发槽；失败只 warn，不影响方向 1 的结算
  await closeGhostBrowsers(machineId, activeSessionIds, now);

  // 方向 1：库里活跃、机器上已不存在的会话按断开结算
  const sessions = await db('sessions')
    .where('machine_id', machineId)
    .whereIn('status', [SessionStatus.CREATED, SessionStatus.CONNECTED])
    .where('created_at', '<', threshold)
    .select('id', 'user_id');

  if (sessions.length === 0) {
    return 0;
  }

  const activeSet = new Set(activeSessionIds);
  let reconciledCount = 0;

  for (const session of sessions) {
    if (activeSet.has(session.id)) {
      continue;
    }

    try {
      const settled = await SessionModel.markDisconnected(session.id, 0);
      if (!settled || settled.status !== SessionStatus.DISCONNECTED) {
        logger.info(`对账：会话已被其他流程结算，跳过 (${session.id}), 当前状态: ${settled?.status ?? '不存在'}`);
        continue;
      }
      reconciledCount++;

      await createWebhookEvent(session.user_id, WebhookEventType.SESSION_DISCONNECTED, {
        session_id: session.id,
        duration: settled.duration ?? 0,
        disconnected_at: now,
        reason: 'machine_session_missing',
      });
    } catch (error: unknown) {
      logger.error(`对账：结算机器 ${machineId} 上缺失的会话失败 (${session.id}):`, error);
    }
  }

  if (reconciledCount > 0) {
    logger.info(`✅ 对账：机器 ${machineId} 上有 ${reconciledCount} 个会话已不存在，结算为 DISCONNECTED`);
  }

  return reconciledCount;
}

/**
 * 启动「创建后从未接入」会话的定时过期巡检（每 intervalMs 毫秒一次）
 */
export function startSessionTimeoutMonitor(intervalMs = 30000): NodeJS.Timeout {
  const timer = setInterval(() => {
    expireUnconnectedSessions().catch((error: unknown) => {
      logger.error('定时结算超时未接入会话失败:', error);
    });
  }, intervalMs);
  logger.info(`✅ 会话接入超时监控服务已启动，检查间隔: ${intervalMs / 1000}秒, 超时: ${DEFAULT_CONNECT_TIMEOUT_MS}ms`);
  return timer;
}
