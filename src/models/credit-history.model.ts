import { Knex } from 'knex';
import { db } from '../config/database.js';
import { CreditHistoryRow } from '@shared/types/tables.js';

export interface CreditHistory extends Omit<CreditHistoryRow, 'metadata' | 'created_at' | 'updated_at'> {
  metadata?: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

export interface CreditHistoryFilter {
  userId?: number;
  action?: string;
  startDate?: Date;
  endDate?: Date;
}

export interface CreditHistoryWithUsername extends CreditHistory {
  username: string | null;
}

/** 列表与计数共用的筛选条件：action=recharge 同时匹配库里历史旧值 add */
function applyCreditHistoryFilters(builder: Knex.QueryBuilder, filters?: CreditHistoryFilter): void {
  if (!filters) return;

  if (filters.userId !== undefined) {
    builder.where('credit_history.user_id', filters.userId);
  }

  if (filters.action) {
    if (filters.action === 'recharge') {
      builder.whereIn('credit_history.action', ['recharge', 'add']);
    } else {
      builder.where('credit_history.action', filters.action);
    }
  }

  if (filters.startDate) {
    builder.where('credit_history.created_at', '>=', filters.startDate);
  }

  if (filters.endDate) {
    const endDate = new Date(filters.endDate);
    endDate.setHours(23, 59, 59, 999);
    builder.where('credit_history.created_at', '<=', endDate);
  }
}

// 点数历史记录模型类
export class CreditHistoryModel {
  // 创建点数历史记录
  static async create(
    data: Omit<CreditHistory, 'id' | 'created_at' | 'updated_at'>,
    trx?: Knex.Transaction
  ): Promise<CreditHistory> {
    const now = new Date();
    const queryBuilder = trx || db;
    const serializedMetadata =
      data.metadata !== undefined && data.metadata !== null
        ? typeof data.metadata === 'string'
          ? data.metadata
          : JSON.stringify(data.metadata)
        : null;
    const result = await queryBuilder('credit_history').insert({
      ...data,
      metadata: serializedMetadata,
      created_at: now,
      updated_at: now,
    });

    return {
      id: result[0],
      ...data,
      created_at: now,
      updated_at: now,
    };
  }

  // 带条件分页查询积分流水（一次 leftJoin 关联用户名，用户被删除时 username 为 null）
  static async findFiltered(options: {
    limit: number;
    offset: number;
    order?: 'asc' | 'desc';
    filters?: CreditHistoryFilter;
  }): Promise<CreditHistoryWithUsername[]> {
    const order = options.order === 'asc' ? 'asc' : 'desc';
    const query = db('credit_history')
      .select('credit_history.*', 'users.username as username')
      .leftJoin('users', 'credit_history.user_id', 'users.id');

    applyCreditHistoryFilters(query, options.filters);

    const rows = await query
      .orderBy('credit_history.created_at', order)
      .orderBy('credit_history.id', order)
      .limit(options.limit)
      .offset(options.offset);

    return rows.map((row: CreditHistoryWithUsername & { username?: string | null }) => ({
      ...row,
      username: row.username ?? null,
    }));
  }

  // 带条件统计积分流水总数
  static async countFiltered(filters?: CreditHistoryFilter): Promise<number> {
    const query = db('credit_history');
    applyCreditHistoryFilters(query, filters);
    const result = await query.count('credit_history.id as count').first();
    return result ? Number(result.count) : 0;
  }

  // 根据用户 ID 获取点数历史记录
  static async findByUserId(userId: number, limit = 10, offset = 0): Promise<CreditHistory[]> {
    return db('credit_history').where('user_id', userId).orderBy('created_at', 'desc').limit(limit).offset(offset);
  }

  // 获取所有点数历史记录
  static async findAll(limit = 10, offset = 0): Promise<CreditHistory[]> {
    return db('credit_history').orderBy('created_at', 'desc').limit(limit).offset(offset);
  }

  // 获取点数历史记录总数
  static async count(): Promise<number> {
    const result = await db('credit_history').count('id as count').first();
    return result ? (result.count as number) : 0;
  }

  // 获取用户点数历史记录总数
  static async countByUserId(userId: number): Promise<number> {
    const result = await db('credit_history').where('user_id', userId).count('id as count').first();
    return result ? (result.count as number) : 0;
  }

  // 获取用户已使用的积分总数
  static async getTotalUsedByUser(userId: number): Promise<number> {
    const result = await db('credit_history')
      .where('user_id', userId)
      .where('action', 'use')
      .sum('amount as total')
      .first();
    return result ? (result.total as number) || 0 : 0;
  }
}
