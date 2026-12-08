import { db } from '../../config/database.js';
import { logger } from '@shared/utils/logger.js';
import type { Knex } from 'knex';
import { SessionStatus } from '@shared/types/index.js';

/** byUser 限制条数是 B-04 新加的：会话页第一版不展示它，取会话数最多的前 10 个即可 */
const MAX_BY_USER_ROWS = 10;

export const statsMethods = {
  async getUserSessionStats(
    userId: number
  ): Promise<{ total_sessions: number; total_duration: number; total_credits_used: number }> {
    try {
      logger.info(`开始查询用户 ${userId} 的会话消耗统计`);

      const totalResult = await db('sessions').where({ user_id: userId }).count('id as count').first();
      const total_sessions = totalResult ? Number(totalResult.count) : 0;

      const durationResult = await db('sessions').where({ user_id: userId }).sum('duration as total').first();
      const total_duration = durationResult && durationResult.total ? Number(durationResult.total) : 0;

      const creditsResult = await db('sessions').where({ user_id: userId }).sum('credits_used as total').first();
      const total_credits_used = creditsResult && creditsResult.total ? Number(creditsResult.total) : 0;

      logger.info(
        `用户 ${userId} 的会话统计: 总会话数=${total_sessions}, 总时长=${total_duration}秒, 总消耗点数=${total_credits_used}点`
      );

      return {
        total_sessions,
        total_duration,
        total_credits_used,
      };
    } catch (error: unknown) {
      logger.error(`获取用户会话统计失败 (userId: ${userId}):`, error);
      return {
        total_sessions: 0,
        total_duration: 0,
        total_credits_used: 0,
      };
    }
  },

  async countActiveByUserId(userId: number): Promise<number> {
    try {
      const { SessionStatus } = await import('@shared/types/index.js');
      const result = await db('sessions')
        .where({ user_id: userId })
        .whereIn('status', [SessionStatus.CREATED, SessionStatus.CONNECTED])
        .count('id as count')
        .first();
      return result ? Number(result.count) : 0;
    } catch (error: unknown) {
      logger.error(`统计用户活跃会话失败 (userId: ${userId}):`, error);
      return 0;
    }
  },

  async countActiveSessions(): Promise<number> {
    try {
      const { SessionStatus } = await import('@shared/types/index.js');
      const result = await db('sessions')
        .whereIn('status', [SessionStatus.CREATED, SessionStatus.CONNECTED])
        .count('id as count')
        .first();
      return result ? Number(result.count) : 0;
    } catch (error: unknown) {
      logger.error('统计活跃会话数失败:', error);
      return 0;
    }
  },

  async countAll(): Promise<number> {
    try {
      const result = await db('sessions').count('id as count').first();
      return result ? Number(result.count) : 0;
    } catch (error: unknown) {
      logger.error('统计总会话数失败:', error);
      return 0;
    }
  },

  async sumUsedCredits(): Promise<number> {
    try {
      const result = await db('sessions').sum('credits_used as total').first();
      return result && result.total ? Number(result.total) : 0;
    } catch (error: unknown) {
      logger.error('计算已使用点数失败:', error);
      return 0;
    }
  },

  async getStats(filters?: { startDate?: Date; endDate?: Date }): Promise<{
    total: number;
    active: number;
    ended: number;
    error: number;
    totalCreditsUsed: number;
    totalDuration: number;
    avgDuration: number;
    byUser: Array<{
      user_id: number;
      username: string;
      sessionCount: number;
      creditsUsed: number;
    }>;
  }> {
    try {
      // 日期口径与改造前的内存实现一致：endDate 补到当天 23:59:59.999
      const applyRange = (builder: Knex.QueryBuilder): void => {
        if (filters?.startDate) {
          builder.where('sessions.created_at', '>=', filters.startDate);
        }
        if (filters?.endDate) {
          const endDate = new Date(filters.endDate);
          endDate.setHours(23, 59, 59, 999);
          builder.where('sessions.created_at', '<=', endDate);
        }
      };

      // 新后台每 15～60 秒轮询这个接口：一条聚合出全部计数，不再把范围内的会话读进内存再数数。
      // 条件计数用 CASE WHEN ... THEN 1（COUNT 只数非 NULL），SQLite 与 MySQL 行为一致
      const totals = await db('sessions')
        .where(applyRange)
        .count({ total: 'sessions.id' })
        .count({
          active: db.raw('CASE WHEN sessions.status IN (?, ?) THEN 1 ELSE NULL END', [
            SessionStatus.CREATED,
            SessionStatus.CONNECTED,
          ]),
        })
        .count({
          ended: db.raw('CASE WHEN sessions.status IN (?, ?, ?) THEN 1 ELSE NULL END', [
            SessionStatus.DISCONNECTED,
            SessionStatus.EXPIRED,
            SessionStatus.COMPLETED,
          ]),
        })
        .count({ error: db.raw('CASE WHEN sessions.status = ? THEN 1 ELSE NULL END', [SessionStatus.ERROR]) })
        .sum({ totalCreditsUsed: 'sessions.credits_used' })
        .sum({ totalDuration: 'sessions.duration' })
        .first();

      // only_full_group_by：非聚合列只有 user_id（分组键），username 用 MAX 取
      const byUserRows = await db('sessions')
        .leftJoin('users', 'sessions.user_id', 'users.id')
        .where(applyRange)
        .select('sessions.user_id')
        .count({ sessionCount: 'sessions.id' })
        .sum({ creditsUsed: 'sessions.credits_used' })
        .max({ username: 'users.username' })
        .groupBy('sessions.user_id');

      interface ByUserRow {
        user_id: string | number;
        username: string | null;
        sessionCount?: string | number;
        creditsUsed?: string | number;
      }

      const byUser = (byUserRows as ByUserRow[])
        .map((row) => ({
          user_id: Number(row.user_id),
          username: row.username as string,
          sessionCount: Number(row.sessionCount ?? 0),
          creditsUsed: Number(row.creditsUsed ?? 0),
        }))
        .sort((a, b) => b.sessionCount - a.sessionCount || a.user_id - b.user_id)
        .slice(0, MAX_BY_USER_ROWS);

      const total = totals ? Number(totals.total) : 0;
      const totalDuration = totals ? Number(totals.totalDuration ?? 0) : 0;

      return {
        total,
        active: totals ? Number(totals.active ?? 0) : 0,
        ended: totals ? Number(totals.ended ?? 0) : 0,
        error: totals ? Number(totals.error ?? 0) : 0,
        totalCreditsUsed: totals ? Number(totals.totalCreditsUsed ?? 0) : 0,
        totalDuration,
        // avgDuration 仍在 Node 里按原公式算，避免数据库 AVG 的舍入差异
        avgDuration: total > 0 ? Math.round(totalDuration / total) : 0,
        byUser,
      };
    } catch (error: unknown) {
      logger.error('获取会话统计失败:', error);
      return {
        total: 0,
        active: 0,
        ended: 0,
        error: 0,
        totalCreditsUsed: 0,
        totalDuration: 0,
        avgDuration: 0,
        byUser: [],
      };
    }
  },
};
