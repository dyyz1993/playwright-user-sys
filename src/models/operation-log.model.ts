import { z } from 'zod';
import type { Knex } from 'knex';
import { logger } from '@shared/utils/logger.js';
import { db } from '../config/database.js';
import { PaginationQuery, PaginatedResponse } from '@shared/types/index.js';
import { OperationLogRow } from '@shared/types/tables.js';

export interface OperationLog extends Omit<OperationLogRow, 'details' | 'created_at' | 'updated_at'> {
  details: Record<string, unknown> | string | null;
  created_at: Date;
  updated_at: Date;
}

export interface CreateOperationLogInput {
  admin_id: number;
  action: string;
  details?: Record<string, unknown> | string | null;
  target_user_id?: number;
}

/** details 是 JSON 列：列里存的必须是一个对象（键值对），数组 / 数字 / 字符串都不算 */
const logDetailsSchema = z.record(z.string(), z.unknown());

/** JSON 解析失败或结构不对时的占位，保留原始内容方便排查 */
const UNPARSEABLE_DETAILS = (raw: OperationLogRow['details']): Record<string, unknown> => ({
  error: '无法解析的数据',
  raw,
});

/**
 * 把 details 列归一成对象：非法 JSON / 不是对象 → { error, raw }；列为空 → null。
 * 返回 null 表示解析失败，由调用方决定要不要打日志。
 */
function parseDetailsColumn(raw: OperationLogRow['details']): Record<string, unknown> | null {
  if (!raw) return null;

  let parsed: unknown;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  } else {
    parsed = raw;
  }

  const result = logDetailsSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

function parseLogDetails(raw: OperationLogRow): OperationLog {
  const details = parseDetailsColumn(raw.details);
  return {
    ...raw,
    details: raw.details && details === null ? UNPARSEABLE_DETAILS(raw.details) : details,
    created_at: new Date(raw.created_at),
    updated_at: new Date(raw.updated_at),
  };
}

export class OperationLogModel {
  // 创建操作日志
  static async create(data: CreateOperationLogInput): Promise<OperationLog> {
    const [id] = await db('operation_logs').insert({
      admin_id: data.admin_id,
      action: data.action,
      details: data.details ? (typeof data.details === 'string' ? data.details : JSON.stringify(data.details)) : null,
      target_user_id: data.target_user_id || null,
      created_at: new Date(),
      updated_at: new Date(),
    });

    const log = await this.findById(id);
    if (!log) {
      throw new Error(`Failed to create operation log with id ${id}`);
    }
    return log;
  }

  // 通过 ID 查找操作日志
  static async findById(id: number): Promise<OperationLog | null> {
    try {
      const log = await db('operation_logs').where({ id }).first();
      if (!log) return null;

      // details 列：合法 JSON 对象 → 原样返回；非法 JSON / 结构不对 → { error, raw } 占位
      const details = parseDetailsColumn(log.details);
      if (log.details && details === null) {
        logger.error(`解析日志详情失败 (ID: ${id}):`, log.details);
        return { ...log, details: UNPARSEABLE_DETAILS(log.details) };
      }
      return { ...log, details };
    } catch (error: unknown) {
      logger.error(`查找日志失败 (ID: ${id}):`, error);
      return null;
    }
  }

  // 获取管理员的所有操作日志（分页）
  static async findByAdminId(adminId: number, query: PaginationQuery = {}): Promise<PaginatedResponse<OperationLog>> {
    try {
      const page = parseInt(query.page || '1', 10);
      const limit = parseInt(query.limit || '10', 10);
      const offset = (page - 1) * limit;
      const OPLOG_SORT_COLUMNS = ['id', 'action', 'created_at', 'updated_at'];
      const ALLOWED_ORDER = ['asc', 'desc'];
      const sort = query.sort && OPLOG_SORT_COLUMNS.includes(query.sort) ? query.sort : 'created_at';
      const order =
        query.order && ALLOWED_ORDER.includes(query.order.toLowerCase())
          ? (query.order.toLowerCase() as 'asc' | 'desc')
          : 'desc';

      const [logs, total] = await Promise.all([
        db('operation_logs').where({ admin_id: adminId }).orderBy(sort, order).limit(limit).offset(offset),
        db('operation_logs').where({ admin_id: adminId }).count('id as count').first(),
      ]);

      return {
        items: logs.map(parseLogDetails),
        total: total ? Number(total.count) : 0,
        page,
        limit,
        totalPages: Math.ceil((total ? Number(total.count) : 0) / limit),
      };
    } catch (error: unknown) {
      logger.error(`获取管理员 ${adminId} 的操作日志失败:`, error);
      return {
        items: [],
        total: 0,
        page: parseInt(query.page || '1', 10),
        limit: parseInt(query.limit || '10', 10),
        totalPages: 0,
      };
    }
  }

  // 获取针对特定用户的所有操作日志（分页）
  static async findByTargetUserId(
    userId: number,
    query: PaginationQuery = {}
  ): Promise<PaginatedResponse<OperationLog>> {
    try {
      const page = parseInt(query.page || '1', 10);
      const limit = parseInt(query.limit || '10', 10);
      const offset = (page - 1) * limit;
      const OPLOG_SORT_COLUMNS = ['id', 'action', 'created_at', 'updated_at'];
      const ALLOWED_ORDER = ['asc', 'desc'];
      const sort = query.sort && OPLOG_SORT_COLUMNS.includes(query.sort) ? query.sort : 'created_at';
      const order =
        query.order && ALLOWED_ORDER.includes(query.order.toLowerCase())
          ? (query.order.toLowerCase() as 'asc' | 'desc')
          : 'desc';

      const [logs, total] = await Promise.all([
        db('operation_logs').where({ target_user_id: userId }).orderBy(sort, order).limit(limit).offset(offset),
        db('operation_logs').where({ target_user_id: userId }).count('id as count').first(),
      ]);

      return {
        items: logs.map(parseLogDetails),
        total: total ? Number(total.count) : 0,
        page,
        limit,
        totalPages: Math.ceil((total ? Number(total.count) : 0) / limit),
      };
    } catch (error: unknown) {
      logger.error(`获取用户 ${userId} 的操作日志失败:`, error);
      return {
        items: [],
        total: 0,
        page: parseInt(query.page || '1', 10),
        limit: parseInt(query.limit || '10', 10),
        totalPages: 0,
      };
    }
  }

  // 获取所有操作日志（分页）
  static async findAll(query: PaginationQuery = {}): Promise<PaginatedResponse<OperationLog>> {
    try {
      const page = parseInt(query.page || '1', 10);
      const limit = parseInt(query.limit || '10', 10);
      const offset = (page - 1) * limit;
      const OPLOG_SORT_COLUMNS = ['id', 'action', 'created_at', 'updated_at'];
      const ALLOWED_ORDER = ['asc', 'desc'];
      const sort = query.sort && OPLOG_SORT_COLUMNS.includes(query.sort) ? query.sort : 'created_at';
      const order =
        query.order && ALLOWED_ORDER.includes(query.order.toLowerCase())
          ? (query.order.toLowerCase() as 'asc' | 'desc')
          : 'desc';

      const [logs, total] = await Promise.all([
        db('operation_logs').orderBy(sort, order).limit(limit).offset(offset),
        db('operation_logs').count('id as count').first(),
      ]);

      return {
        items: logs.map(parseLogDetails),
        total: total ? Number(total.count) : 0,
        page,
        limit,
        totalPages: Math.ceil((total ? Number(total.count) : 0) / limit),
      };
    } catch (error: unknown) {
      logger.error('获取操作日志失败:', error);
      // 返回空数据
      return {
        items: [],
        total: 0,
        page: parseInt(query.page || '1', 10),
        limit: parseInt(query.limit || '10', 10),
        totalPages: 0,
      };
    }
  }

  // 分页查询日志(带筛选)
  static async paginate(
    page: number = 1,
    limit: number = 20,
    filters?: {
      action?: string;
      startDate?: Date;
      endDate?: Date;
      search?: string;
    }
  ): Promise<PaginatedResponse<OperationLog & { username?: string; role?: string }>> {
    try {
      const offset = (page - 1) * limit;

      // 列表与计数共用同一份筛选条件，确保 total 与分页数据完全一致
      const applyFilters = (query: Knex.QueryBuilder): void => {
        if (filters?.action) {
          query.where('operation_logs.action', filters.action);
        }

        if (filters?.startDate) {
          query.where('operation_logs.created_at', '>=', filters.startDate);
        }

        if (filters?.endDate) {
          const endDate = new Date(filters.endDate);
          endDate.setHours(23, 59, 59, 999);
          query.where('operation_logs.created_at', '<=', endDate);
        }

        if (filters?.search) {
          const kw = `%${filters.search.toLowerCase()}%`;
          const isMySQL = db.client?.config?.client === 'mysql2';
          const detailsExpr = isMySQL
            ? 'LOWER(CAST(operation_logs.details AS CHAR)) LIKE ?'
            : 'LOWER(CAST(operation_logs.details AS TEXT)) LIKE ?';
          query.andWhere((b) => {
            b.whereRaw('LOWER(users.username) LIKE ?', [kw])
              .orWhereRaw('LOWER(tu.username) LIKE ?', [kw])
              .orWhereRaw(detailsExpr, [kw]);
          });
        }
      };

      // 先获取总数（leftJoin 1:1 不会放大行数，且保留 target_user_id 为 null 的记录）
      const totalResult = await db('operation_logs')
        .leftJoin('users', 'operation_logs.admin_id', 'users.id')
        .leftJoin('users as tu', 'operation_logs.target_user_id', 'tu.id')
        .modify(applyFilters)
        .count('operation_logs.id as count')
        .first();
      const total = totalResult ? Number(totalResult.count) : 0;

      // 再获取分页数据（带 join）
      const logs = await db('operation_logs')
        .select('operation_logs.*', 'users.username', 'users.role')
        .leftJoin('users', 'operation_logs.admin_id', 'users.id')
        .leftJoin('users as tu', 'operation_logs.target_user_id', 'tu.id')
        .modify(applyFilters)
        .orderBy('operation_logs.created_at', 'desc')
        .limit(limit)
        .offset(offset);

      return {
        items: logs.map(parseLogDetails),
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      };
    } catch (error: unknown) {
      logger.error('分页查询操作日志失败:', error);
      return {
        items: [],
        total: 0,
        page,
        limit,
        totalPages: 0,
      };
    }
  }

  // 获取操作统计
  static async getStats(filters?: {
    startDate?: Date;
    endDate?: Date;
  }): Promise<{ total: number; byAction: Record<string, number> }> {
    try {
      let query = db('operation_logs');

      if (filters?.startDate) {
        query = query.where('created_at', '>=', filters.startDate);
      }

      if (filters?.endDate) {
        const endDate = new Date(filters.endDate);
        endDate.setHours(23, 59, 59, 999);
        query = query.where('created_at', '<=', endDate);
      }

      const logs = await query;

      const byAction: Record<string, number> = {};
      logs.forEach((log: OperationLogRow) => {
        const action = log.action;
        byAction[action] = (byAction[action] || 0) + 1;
      });

      return {
        total: logs.length,
        byAction,
      };
    } catch (error: unknown) {
      logger.error('获取操作统计失败:', error);
      return { total: 0, byAction: {} };
    }
  }
}

export default OperationLogModel;
