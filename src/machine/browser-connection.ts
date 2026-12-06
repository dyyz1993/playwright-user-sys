import { logger } from '@shared/utils/logger.js';
import { CONFIG } from './config.js';
import type { SessionInfo, ConnectionInfo } from './types.js';
import type { SessionCloseReason } from '@shared/types/grpc.js';

export interface ConnectionState {
  sessions: Map<string, SessionInfo>;
  connections: Map<string, ConnectionInfo>;
  disconnectionTimers: Map<string, NodeJS.Timeout>;
  /** 会话创建后等待客户端接入的超时定时器（按会话 ID），客户端接入或会话关闭时清除 */
  connectTimers: Map<string, NodeJS.Timeout>;
  emit(event: string, ...args: unknown[]): boolean;
}

/**
 * 正在被机器端回收（空闲超时 / 资源紧张）而关闭的会话及其原因。
 * 放在模块级 WeakMap 而不是加到 state 上：closeBrowser 和 handleDisconnection 要共用这一份判断，又不改 state 的形状。
 * 键是 state.sessions 这个 Map 而不是 state 本身：线上的 BrowserService.getState() 每次调用都返回一个新的对象字面量
 * （共用同一批 Map），拿 state 当键的话登记和查询永远对不上（端到端实测踩过）。
 */
const reclaimReasons = new WeakMap<ConnectionState['sessions'], Map<string, SessionCloseReason>>();

/** 登记一次带原因的关闭。必须在关闭开始前调用：proxy 的 socket close 回调在 browser.close() 期间就会跑 */
export function setReclaimReason(state: ConnectionState, sessionId: string, reason: SessionCloseReason): void {
  let reasons = reclaimReasons.get(state.sessions);
  if (!reasons) {
    reasons = new Map();
    reclaimReasons.set(state.sessions, reasons);
  }
  reasons.set(sessionId, reason);
}

export function clearReclaimReason(state: ConnectionState, sessionId: string): void {
  reclaimReasons.get(state.sessions)?.delete(sessionId);
}

export function getReclaimReason(state: ConnectionState, sessionId: string): SessionCloseReason | undefined {
  return reclaimReasons.get(state.sessions)?.get(sessionId);
}

/**
 * 清除会话的"等待客户端接入"超时定时器（如有）
 */
export function clearConnectTimer(state: ConnectionState, sessionId: string): void {
  if (state.connectTimers?.has(sessionId)) {
    clearTimeout(state.connectTimers?.get(sessionId));
    state.connectTimers?.delete(sessionId);
  }
}

/**
 * 会话注册后启动"等待客户端接入"超时定时器（CONFIG.sessionTimeout 毫秒，<= 0 表示关闭）
 * 到期时会话仍无任何客户端接入过且仍存活，则关闭浏览器释放并发槽；
 * 定时器 unref，不阻止进程退出
 */
export function scheduleConnectTimeout(
  state: ConnectionState,
  sessionId: string,
  closeBrowserFn: (sessionId: string) => Promise<boolean>
): void {
  clearConnectTimer(state, sessionId);

  if (!(CONFIG.sessionTimeout > 0)) {
    return;
  }

  const timer = setTimeout(() => {
    state.connectTimers.delete(sessionId);
    if (!state.sessions.has(sessionId) || state.connections.has(sessionId)) {
      return;
    }
    logger.info(
      `会话创建后超时无客户端接入，关闭浏览器 (sessionId: ${sessionId}, 超时时间: ${CONFIG.sessionTimeout}ms)`
    );
    closeBrowserFn(sessionId)
      .then((success) => logger.info(`超时会话浏览器关闭 ${success ? '成功' : '失败'} (sessionId: ${sessionId})`))
      .catch((error: unknown) => logger.error(`关闭超时会话浏览器出错 (sessionId: ${sessionId}):`, error));
  }, CONFIG.sessionTimeout);
  timer.unref();
  state.connectTimers.set(sessionId, timer);
}

export function updateSessionActivity(state: ConnectionState, sessionId: string): void {
  const session = state.sessions.get(sessionId);
  if (session) {
    session.lastActivity = Date.now();
  }
}

export function handleConnection(state: ConnectionState, sessionId: string): void {
  const now = Date.now();
  const session = state.sessions.get(sessionId);
  if (!session) {
    logger.warn(`处理连接：会话不存在 (sessionId: ${sessionId})`);
    return;
  }

  if (state.disconnectionTimers.has(sessionId)) {
    clearTimeout(state.disconnectionTimers.get(sessionId)!);
    state.disconnectionTimers.delete(sessionId);
    logger.info(`已清除断开连接计时器 (sessionId: ${sessionId})`);
  }

  // 客户端已接入，不再适用"从未接入超时"
  clearConnectTimer(state, sessionId);

  const previousTotalTime = state.connections.has(sessionId) ? state.connections.get(sessionId)!.totalConnectedTime : 0;

  state.connections.set(sessionId, {
    connectedAt: now,
    lastActivity: now,
    totalConnectedTime: previousTotalTime,
  });
  state.emit('sessionConnected', sessionId);
  logger.info(`用户已连接到会话 (sessionId: ${sessionId})`);
}

export function updateActivity(state: ConnectionState, sessionId: string): void {
  const connection = state.connections.get(sessionId);
  if (connection) {
    connection.lastActivity = Date.now();
    logger.debug(`已更新用户活动时间 (sessionId: ${sessionId})`);
  }
}

export function handleDisconnection(
  state: ConnectionState,
  sessionId: string,
  closeBrowserFn: (sessionId: string) => Promise<boolean>
): void {
  // 机器端自己回收会话（空闲超时 / 资源紧张）时浏览器被关，还连着的客户端连接会跟着断：这不是「用户断开」。
  // 不上报 disconnected、也不起断连定时器，让随后带原因的 closed 成为这次关闭唯一的状态上报。
  // 否则管理端先收到 disconnected 就按终态结算了，带原因的 closed 会被跳过，回收原因丢失（端到端实测）
  const reclaimReason = getReclaimReason(state, sessionId);
  if (reclaimReason) {
    logger.info(`客户端连接随会话回收一起断开，不按用户断开处理 (sessionId: ${sessionId}, 原因: ${reclaimReason})`);
    return;
  }

  logger.info(`开始处理用户断开连接 (sessionId: ${sessionId})`);
  if (state.disconnectionTimers.has(sessionId)) {
    logger.warn(`断开连接处理已在进行中 (sessionId: ${sessionId})`);
    return;
  }
  const connection = state.connections.get(sessionId);
  if (connection) {
    const now = Date.now();
    const connectionDuration = Math.floor((now - connection.connectedAt) / 1000);
    connection.totalConnectedTime += connectionDuration;
    state.emit('sessionDisconnected', sessionId, connection.totalConnectedTime);
    logger.info(
      `用户已断开会话连接 (sessionId: ${sessionId}, 本次连接时长: ${connectionDuration}秒, 总连接时长: ${connection.totalConnectedTime}秒)`
    );
  } else {
    logger.warn(`处理断开连接：找不到连接信息 (sessionId: ${sessionId})`);
  }
  logger.info(`设置断开连接计时器 (sessionId: ${sessionId}, 超时时间: ${CONFIG.disconnectionTimeout}ms)`);
  const timer = setTimeout(() => {
    logger.info(`会话连接超时，准备关闭浏览器 (sessionId: ${sessionId})`);
    closeBrowserFn(sessionId)
      .then((success) => logger.info(`超时会话浏览器关闭 ${success ? '成功' : '失败'} (sessionId: ${sessionId})`))
      .catch((error: unknown) => logger.error(`关闭超时会话浏览器出错 (sessionId: ${sessionId}):`, error));
    state.disconnectionTimers.delete(sessionId);
  }, CONFIG.disconnectionTimeout);
  state.disconnectionTimers.set(sessionId, timer);
}

/**
 * 空闲巡检（#99）：每 CONFIG.activityReportInterval 毫秒看一遍已连接的会话，
 * 客户端连续 CONFIG.sessionActivityTimeout 毫秒没发来任何数据消息（见 ws-frame-classifier）就以 idle_timeout 关闭。
 * sessionActivityTimeout <= 0 表示关闭空闲回收。
 *
 * 「客户端多久没发消息」只有机器端看得到（客户端可能直连机器），所以巡检放在这里、不依赖资源压力。
 * 返回 interval，由调用方在停机时交给 stopActivityReporting。
 */
export function startActivityReporting(
  state: ConnectionState,
  closeSession: (sessionId: string, reason: SessionCloseReason) => Promise<boolean>
): NodeJS.Timeout {
  // 正在关闭中的会话：closeBrowser 有在途保护，这里只为了一轮轮巡检不要重复打日志 / 重复发起
  const reclaiming = new Set<string>();

  const reclaim = async (sessionId: string, idleMs: number): Promise<void> => {
    try {
      const success = await closeSession(sessionId, 'idle_timeout');
      logger.info(
        `空闲会话浏览器关闭 ${success ? '成功' : '失败'} (sessionId: ${sessionId}, 已空闲: ${Math.floor(idleMs / 1000)}秒)`
      );
    } catch (error: unknown) {
      logger.error(`关闭空闲会话浏览器出错 (sessionId: ${sessionId}):`, error);
    } finally {
      reclaiming.delete(sessionId);
    }
  };

  const interval = setInterval(() => {
    if (!(CONFIG.sessionActivityTimeout > 0)) {
      return;
    }
    const now = Date.now();
    for (const [sessionId, connection] of state.connections.entries()) {
      // 已经在断开流程里的会话到点会被 DISCONNECTION_TIMEOUT 关掉，不重复处理
      if (state.disconnectionTimers.has(sessionId) || reclaiming.has(sessionId)) {
        continue;
      }
      // 浏览器已经不在了：没什么可回收的（正常情况下连接记录会跟着会话一起清掉）
      if (!state.sessions.has(sessionId)) {
        continue;
      }
      const idleMs = now - connection.lastActivity;
      if (idleMs >= CONFIG.sessionActivityTimeout) {
        logger.warn(
          `会话空闲超时，回收浏览器 (sessionId: ${sessionId}, 已空闲: ${Math.floor(idleMs / 1000)}秒, 阈值: ${CONFIG.sessionActivityTimeout}ms)`
        );
        reclaiming.add(sessionId);
        void reclaim(sessionId, idleMs);
      }
    }
  }, CONFIG.activityReportInterval);
  return interval;
}

export function stopActivityReporting(interval: NodeJS.Timeout | null): null {
  if (interval) {
    clearInterval(interval);
  }
  return null;
}

// ---------------------------------------------------------------------------
// 提前回收（#100）：资源紧张时由管理端通过 gRPC ReclaimIdleSessions 发起
// ---------------------------------------------------------------------------

export interface ReclaimIdleOptions {
  /** 至少空闲这么久（毫秒）的已连接会话才算候选 */
  minIdleMs: number;
  /** 最多回收几个 */
  maxCount: number;
}

export interface ReclaimIdleResult {
  /** 实际回收掉的会话 id */
  reclaimed: string[];
  /** 已选中、但轮到它时客户端又有了活动（或已经不在了）而没有回收的数量 */
  skipped: number;
}

export interface IdleSessionInfo {
  sessionId: string;
  idleMs: number;
  connectedAt: number;
  /** 最后一次收到客户端数据消息的时刻（Unix 毫秒） */
  lastActivity: number;
}

/** 列出当前已连接会话的空闲情况（心跳、日志、调试用）；浏览器已经不在了的连接记录不算 */
export function listIdleSessions(state: ConnectionState, now: number = Date.now()): IdleSessionInfo[] {
  const result: IdleSessionInfo[] = [];
  for (const [sessionId, connection] of state.connections.entries()) {
    if (!state.sessions.has(sessionId)) {
      continue;
    }
    result.push({
      sessionId,
      idleMs: Math.max(0, now - connection.lastActivity),
      connectedAt: connection.connectedAt,
      lastActivity: connection.lastActivity,
    });
  }
  return result;
}

/**
 * 心跳用：按 state.sessions 的键顺序给出每个会话的最后活动时间（Unix 毫秒），与 browserService.sessionKeys() 严格同序同长。
 * 取 connection.lastActivity（最后一次收到客户端数据消息的时刻）而不是 now - idleMs：idleMs 被 clamp 到不小于 0，
 * 且两次取时钟会有偏差，直接给原始时间戳最准。还没有客户端接入过的会话填 0（proto 默认值，管理端按未知处理）。
 */
export function listSessionLastActivity(state: ConnectionState): number[] {
  const result: number[] = [];
  for (const sessionId of state.sessions.keys()) {
    const connection = state.connections.get(sessionId);
    result.push(connection ? connection.lastActivity : 0);
  }
  return result;
}

/**
 * 按空闲时长从长到短关闭最多 maxCount 个已连接会话，关闭原因 resource_pressure。
 * 逐个关闭（等上一个关完再关下一个）：浏览器关闭要等进程退出、清用户数据目录，并发关会瞬间放大资源压力。
 * 轮到每个候选时再核对一次空闲时长——排队期间客户端可能又开始发消息了，活跃的会话任何时候都不能被回收。
 */
export async function reclaimIdleSessions(
  state: ConnectionState,
  options: ReclaimIdleOptions,
  closeSession: (sessionId: string, reason: SessionCloseReason) => Promise<boolean>,
  now: number = Date.now()
): Promise<ReclaimIdleResult> {
  const isReclaimable = (sessionId: string, at: number, minIdleMs: number): boolean => {
    const connection = state.connections.get(sessionId);
    return (
      connection !== undefined &&
      state.sessions.has(sessionId) &&
      !state.disconnectionTimers.has(sessionId) &&
      at - connection.lastActivity >= minIdleMs
    );
  };

  const candidates = listIdleSessions(state, now)
    .filter((item) => isReclaimable(item.sessionId, now, options.minIdleMs))
    // 空闲最久的排最前（idleMs 最大 = lastActivity 最小）；空闲时长完全相同时按 sessionId 排序，保证结果稳定
    .sort((a, b) => b.idleMs - a.idleMs || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0))
    .slice(0, Math.max(0, options.maxCount));

  const reclaimed: string[] = [];
  let skipped = 0;

  for (const { sessionId } of candidates) {
    // 用真实时钟再核对一次：now 是选中那一刻的，关闭前面的会话已经花了不少时间
    if (!isReclaimable(sessionId, Math.max(now, Date.now()), options.minIdleMs)) {
      skipped++;
      logger.info(`提前回收跳过：会话不再满足条件 (sessionId: ${sessionId}, 要求空闲: ${options.minIdleMs}ms)`);
      continue;
    }
    let success = false;
    try {
      success = await closeSession(sessionId, 'resource_pressure');
    } catch (error: unknown) {
      logger.error(`提前回收关闭浏览器出错 (sessionId: ${sessionId}):`, error);
    }
    if (success) {
      reclaimed.push(sessionId);
    } else {
      // 关闭函数返回 false = 会话已经不在了
      skipped++;
    }
  }

  return { reclaimed, skipped };
}
