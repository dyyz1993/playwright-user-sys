import { db } from '../../config/database.js';
import { SessionStatus, PaginatedResponse } from '@shared/types/index.js';
import { logger } from '@shared/utils/logger.js';
import type { Knex } from 'knex';
import type { SessionFilterOptions, SessionListItemWithMachine } from './types.js';
import { attachRelationColumns } from './types.js';

/** 列表查询与计数查询共用的 where 子句（两边必须同一份逻辑，漏一边总数就对不上） */
function applySessionFilters(builder: Knex.QueryBuilder, filters?: SessionFilterOptions): void {
  if (!filters) return;

  if (filters.status) {
    const status = filters.status;
    if (status === 'active') {
      builder.whereIn('sessions.status', [SessionStatus.CREATED, SessionStatus.CONNECTED]);
    } else if (status === 'ended') {
      builder.whereIn('sessions.status', [
        SessionStatus.DISCONNECTED,
        SessionStatus.EXPIRED,
        SessionStatus.COMPLETED,
      ]);
    } else if (status === 'error') {
      builder.where('sessions.status', SessionStatus.ERROR);
    } else {
      builder.where('sessions.status', status);
    }
  }

  if (filters.userId) {
    builder.where('sessions.user_id', filters.userId);
  }

  if (filters.startDate) {
    builder.where('sessions.created_at', '>=', filters.startDate);
  }
  if (filters.endDate) {
    const endDate = new Date(filters.endDate);
    endDate.setHours(23, 59, 59, 999);
    builder.where('sessions.created_at', '<=', endDate);
  }

  if (filters.machineId) {
    builder.where('sessions.machine_id', filters.machineId);
  }

  if (filters.search) {
    const keyword = filters.search;
    builder.andWhere((sub) => {
      sub
        .where('sessions.id', 'like', `${keyword}%`) // 会话 ID 前缀匹配
        .orWhere('users.username', 'like', `%${keyword}%`) // 所属用户的用户名包含
        .orWhere('users.email', 'like', `%${keyword}%`); // 或邮箱包含
    });
  }
}

export const paginateMethods = {
  async paginate(
    page: number = 1,
    limit: number = 10,
    filters?: SessionFilterOptions
  ): Promise<PaginatedResponse<SessionListItemWithMachine>> {
    try {
      const offset = (page - 1) * limit;

      const query = db('sessions')
        .select(
          'sessions.*',
          'users.username',
          'machines.hostname as machine_name',
          'machines.ip as machine_ip',
          'machines.proxy_port as machine_proxy_port'
        )
        .leftJoin('users', 'sessions.user_id', 'users.id')
        .leftJoin('machines', 'sessions.machine_id', 'machines.id');
      applySessionFilters(query, filters);

      // 计数查询带同样的 users join：search 要按用户名 / 邮箱过滤；left join 用户表是 1:1，不会放大行数
      const countQuery = db('sessions').leftJoin('users', 'sessions.user_id', 'users.id');
      applySessionFilters(countQuery, filters);

      const totalResult = await countQuery.count('* as count').first();

      const sessions = await query.orderBy('sessions.created_at', 'desc').limit(limit).offset(offset);

      return {
        items: sessions.map(attachRelationColumns),
        total: totalResult ? Number(totalResult.count) : 0,
        page,
        limit,
        totalPages: Math.ceil((totalResult ? Number(totalResult.count) : 0) / limit),
      };
    } catch (error: unknown) {
      logger.error('分页查询会话失败:', error);
      return {
        items: [],
        total: 0,
        page,
        limit,
        totalPages: 0,
      };
    }
  },

  async paginateSorted(
    page: number = 1,
    limit: number = 10,
    options?: {
      sort?: string;
      order?: 'asc' | 'desc';
      filters?: SessionFilterOptions;
    }
  ): Promise<PaginatedResponse<SessionListItemWithMachine>> {
    try {
      const offset = (page - 1) * limit;
      const sort = options?.sort || 'created_at';
      const order = options?.order || 'desc';

      const query = db('sessions')
        .select(
          'sessions.*',
          'users.username',
          'machines.hostname as machine_name',
          'machines.ip as machine_ip',
          'machines.proxy_port as machine_proxy_port'
        )
        .leftJoin('users', 'sessions.user_id', 'users.id')
        .leftJoin('machines', 'sessions.machine_id', 'machines.id');
      applySessionFilters(query, options?.filters);

      const validSortFields = ['created_at', 'duration', 'credits_used', 'updated_at', 'start_time'];
      const validSortField = validSortFields.includes(sort) ? sort : 'created_at';
      const validOrder = order === 'asc' || order === 'desc' ? order : 'desc';

      const countQuery = db('sessions').leftJoin('users', 'sessions.user_id', 'users.id');
      applySessionFilters(countQuery, options?.filters);

      const totalResult = await countQuery.count('* as count').first();

      const sessions = await query.orderBy(`sessions.${validSortField}`, validOrder).limit(limit).offset(offset);

      return {
        items: sessions.map(attachRelationColumns),
        total: totalResult ? Number(totalResult.count) : 0,
        page,
        limit,
        totalPages: Math.ceil((totalResult ? Number(totalResult.count) : 0) / limit),
      };
    } catch (error: unknown) {
      logger.error('分页查询会话失败:', error);
      return {
        items: [],
        total: 0,
        page,
        limit,
        totalPages: 0,
      };
    }
  },
};
