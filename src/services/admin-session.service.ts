import { SessionModel } from '../models/session/index.js';
import { UserModel } from '../models/user.model.js';
import { SessionStatus, WebhookEventType } from '@shared/types/index.js';
import type { Session } from '../models/session/index.js';
import { logger } from '@shared/utils/logger.js';
import { createWebhookEvent } from '../utils/webhook.js';
import { connectionManager } from './machine-grpc/index.js';

export interface BatchReleaseResult {
  released: string[];
  failed: Array<{ sessionId: string; error: string }>;
}

/** 单条结束的三种结果：路由把它们映射成 404 / 409 / 200 */
export type ReleaseOneResult =
  { outcome: 'not_found' } | { outcome: 'already_finished' } | { outcome: 'ok'; session: Session };

// 管理端接口不回传登录态（2026-12-08 热修）：options.storageState / cookies / localStorage 是
// 明文的登录凭据，管理后台的页面（EJS 不渲染 options）和接口都用不到它们；机器端要真值，
// 走 SessionModel 直读，不经这个 service 的三个读接口（列表 / 用户会话 / 详情）。
const LOGIN_STATE_OPTION_KEYS = ['storageState', 'cookies', 'localStorage'] as const;

function redactLoginState<T extends { options?: unknown }>(session: T): T {
  if (!session.options || typeof session.options !== 'object') return session;
  const options = { ...(session.options as Record<string, unknown>) };
  for (const key of LOGIN_STATE_OPTION_KEYS) delete options[key];
  return { ...session, options };
}

export async function batchReleaseSessions(sessionIds: string[]): Promise<BatchReleaseResult> {
  const released: string[] = [];
  const failed: Array<{ sessionId: string; error: string }> = [];

  for (const sessionId of sessionIds) {
    try {
      const session = await SessionModel.findById(sessionId);
      if (!session) {
        failed.push({ sessionId, error: '会话不存在' });
        continue;
      }

      if (session.status === SessionStatus.DISCONNECTED || session.status === SessionStatus.ERROR) {
        if (session.machine_id) {
          try {
            await connectionManager.closeBrowser(session.machine_id, sessionId);
          } catch (_machineError: unknown) {
            // The database is already terminal, but the machine may still hold the shared browser.
          }
        }
        released.push(sessionId);
        continue;
      }

      if (!session.machine_id) {
        const now = new Date();
        const startTime = session.start_time ? new Date(session.start_time) : new Date(session.created_at);
        const duration = Math.floor((now.getTime() - startTime.getTime()) / 1000);

        await SessionModel.markDisconnected(sessionId, duration);

        released.push(sessionId);
        continue;
      }

      try {
        await connectionManager.closeBrowser(session.machine_id, sessionId);

        const now = new Date();
        const startTime = session.start_time ? new Date(session.start_time) : new Date(session.created_at);
        const duration = Math.floor((now.getTime() - startTime.getTime()) / 1000);

        await SessionModel.markDisconnected(sessionId, duration);
        // 机器实例计数已在 markDisconnected 事务内递减，这里不再额外递减

        await createWebhookEvent(session.user_id, WebhookEventType.SESSION_DISCONNECTED, {
          session_id: sessionId,
          disconnected_at: new Date(),
        });

        released.push(sessionId);
      } catch (_machineError: unknown) {
        const now = new Date();
        const startTime = session.start_time ? new Date(session.start_time) : new Date(session.created_at);
        const duration = Math.floor((now.getTime() - startTime.getTime()) / 1000);
        await SessionModel.markDisconnected(sessionId, duration);

        released.push(sessionId);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '结束失败';
      failed.push({ sessionId, error: message });
    }
  }

  return { released, failed };
}

/**
 * 单条结束（与批量结束行为不同，不要合并）：
 * - completed / expired 已经是终态：回 409（session_already_finished），不通知机器也不改库；
 *   批量方法会把这两种也算进 released（只去关浏览器），单条接口必须给出明确的「已结束」语义。
 * - created / connected / disconnected / error 都可以结束：尽力通知机器关浏览器（失败只记日志）→
 *   markDisconnected（created / connected 在它的事务里结算；disconnected / error 被终态守卫拦下，状态不变）→
 *   回读写入的那一行，返回的 status / end_time 都是回读值。
 */
export async function releaseOne(sessionId: string): Promise<ReleaseOneResult> {
  const session = await SessionModel.findById(sessionId);
  if (!session) {
    return { outcome: 'not_found' };
  }

  if (session.status === SessionStatus.COMPLETED || session.status === SessionStatus.EXPIRED) {
    return { outcome: 'already_finished' };
  }

  if (session.machine_id) {
    try {
      await connectionManager.closeBrowser(session.machine_id, sessionId);
    } catch (error: unknown) {
      // 数据库还没进终态，关浏览器失败不阻塞结算（机器可能已经不在线）
      logger.warn(`结束会话时通知机器释放失败，继续结算 (sessionId: ${sessionId})`, { err: error });
    }
  }

  const now = new Date();
  const startTime = session.start_time ? new Date(session.start_time) : new Date(session.created_at);
  const duration = Math.floor((now.getTime() - startTime.getTime()) / 1000);

  // markDisconnected 的返回值就是回读的会话；返回 null 说明会话在这一步之前被删了，按不存在处理
  const updated = await SessionModel.markDisconnected(sessionId, duration);
  if (!updated) {
    return { outcome: 'not_found' };
  }

  return { outcome: 'ok', session: updated };
}

export async function getUserSessions(userId: number, options: { page: string; limit: string }) {
  const sessions = await SessionModel.findByUserId(userId, options);
  return { ...sessions, items: (sessions.items ?? []).map(redactLoginState) };
}

export async function findUserById(userId: number) {
  return UserModel.findById(userId);
}

export async function listSessions(query: {
  page: string;
  limit: string;
  sort: string;
  order: string;
  status?: string;
  userId?: string;
  startDate?: string;
  endDate?: string;
  dateRange?: string;
  search?: string;
  machineId?: string;
}) {
  const page = parseInt(query.page || '1');
  const limit = parseInt(query.limit || '20');
  const sort = query.sort || 'created_at';
  const order = (query.order || 'desc') as 'asc' | 'desc';

  const filters: {
    status?: string;
    userId?: number;
    startDate?: Date;
    endDate?: Date;
    search?: string;
    machineId?: string;
  } = {};

  if (query.status) {
    filters.status = query.status;
  }

  if (query.userId) {
    filters.userId = parseInt(query.userId);
  }

  if (query.search) {
    filters.search = query.search;
  }

  if (query.machineId) {
    filters.machineId = query.machineId;
  }

  if (query.dateRange && query.dateRange !== 'all') {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    if (query.dateRange === 'today') {
      filters.startDate = today;
    } else if (query.dateRange === 'yesterday') {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      filters.startDate = yesterday;
      filters.endDate = yesterday;
    } else if (query.dateRange === 'week') {
      const startOfWeek = new Date(today);
      startOfWeek.setDate(today.getDate() - today.getDay());
      filters.startDate = startOfWeek;
    } else if (query.dateRange === 'month') {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      filters.startDate = startOfMonth;
    }
  }

  if (query.startDate) {
    filters.startDate = new Date(query.startDate);
  }
  if (query.endDate) {
    filters.endDate = new Date(query.endDate);
  }

  const result = await SessionModel.paginateSorted(page, limit, {
    sort,
    order,
    filters: Object.keys(filters).length > 0 ? filters : undefined,
  });

  return { ...result, items: (result.items ?? []).map(redactLoginState) };
}

export async function getSessionStats(query: { startDate?: string; endDate?: string; dateRange?: string }) {
  const filters: { startDate?: Date; endDate?: Date } = {};

  if (query.dateRange && query.dateRange !== 'all') {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    if (query.dateRange === 'today') {
      filters.startDate = today;
    } else if (query.dateRange === 'yesterday') {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      filters.startDate = yesterday;
      filters.endDate = yesterday;
    } else if (query.dateRange === 'week') {
      const startOfWeek = new Date(today);
      startOfWeek.setDate(today.getDate() - today.getDay());
      filters.startDate = startOfWeek;
    } else if (query.dateRange === 'month') {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      filters.startDate = startOfMonth;
    }
  }

  if (query.startDate) {
    filters.startDate = new Date(query.startDate);
  }
  if (query.endDate) {
    filters.endDate = new Date(query.endDate);
  }

  const stats = await SessionModel.getStats(Object.keys(filters).length > 0 ? filters : undefined);
  return stats;
}

export async function getSessionDetail(sessionId: string) {
  const session = await SessionModel.getDetailById(sessionId);
  return session ? redactLoginState(session) : session;
}

export async function refreshSessionStatus(sessionIds?: string[]): Promise<Array<{ id: string; status: string }>> {
  let sessions: Array<{ id: string; status: string }> = [];

  if (sessionIds && sessionIds.length > 0) {
    for (const sessionId of sessionIds) {
      const session = await SessionModel.findById(sessionId);
      if (session) {
        sessions.push({ id: session.id, status: session.status });
      }
    }
  } else {
    sessions = await SessionModel.findActiveSessions();
    sessions = sessions.map((s) => ({ id: s.id, status: s.status }));
  }

  return sessions;
}
