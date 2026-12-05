import { z } from 'zod';
import { db } from '../config/database.js';
import { logger } from '@shared/utils/logger.js';
import { WebhookEventType, PaginationQuery, PaginatedResponse } from '@shared/types/index.js';
import { WebhookEventRow } from '@shared/types/tables.js';

type WebhookPayload = Record<string, unknown>;

/** payload 是 JSON 列：列里存的必须是一个对象，数组 / 数字 / 字符串 / null 都不算 */
const webhookPayloadSchema = z.record(z.string(), z.unknown());

/** 非法 JSON 或结构不对时保留原始内容，方便排查 */
const UNPARSEABLE_PAYLOAD = (raw: string): WebhookPayload => ({ raw });

function safeParsePayload(raw: string): WebhookPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    logger.warn('Invalid JSON in webhook payload: %s', raw);
    return UNPARSEABLE_PAYLOAD(raw);
  }

  const result = webhookPayloadSchema.safeParse(parsed);
  if (!result.success) {
    logger.warn('Webhook payload is not an object: %s', raw);
    return UNPARSEABLE_PAYLOAD(raw);
  }
  return result.data;
}

export interface WebhookEvent extends Omit<WebhookEventRow, 'payload' | 'last_attempt' | 'created_at' | 'updated_at'> {
  payload: Record<string, unknown>;
  last_attempt: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface CreateWebhookEventInput {
  user_id: number;
  event_type: WebhookEventType;
  payload: Record<string, unknown>;
}

export class WebhookEventModel {
  // 创建 Webhook 事件
  static async create(data: CreateWebhookEventInput): Promise<WebhookEvent> {
    const [id] = await db('webhook_events').insert({
      user_id: data.user_id,
      event_type: data.event_type,
      payload: JSON.stringify(data.payload),
      delivered: false,
      attempts: 0,
      created_at: new Date(),
      updated_at: new Date(),
    });

    return (await this.findById(id))!;
  }

  // 通过 ID 查找 Webhook 事件
  static async findById(id: number): Promise<WebhookEvent | null> {
    const event = await db('webhook_events').where({ id }).first();
    if (!event) return null;

    return {
      ...event,
      payload: safeParsePayload(event.payload),
    };
  }

  // 标记 Webhook 事件已发送
  static async markDelivered(id: number): Promise<WebhookEvent | null> {
    await db('webhook_events')
      .where({ id })
      .update({
        delivered: true,
        attempts: db.raw('attempts + 1'),
        last_attempt: new Date(),
        updated_at: new Date(),
      });

    return this.findById(id);
  }

  // 标记 Webhook 事件发送失败
  static async markFailed(id: number, error: string): Promise<WebhookEvent | null> {
    await db('webhook_events')
      .where({ id })
      .update({
        delivered: false,
        attempts: db.raw('attempts + 1'),
        last_attempt: new Date(),
        error,
        updated_at: new Date(),
      });

    return this.findById(id);
  }

  // 获取用户的所有 Webhook 事件（分页）
  static async findByUserId(userId: number, query: PaginationQuery = {}): Promise<PaginatedResponse<WebhookEvent>> {
    const page = parseInt(query.page || '1', 10);
    const limit = parseInt(query.limit || '10', 10);
    const offset = (page - 1) * limit;
    const sort = query.sort || 'created_at';
    const order = query.order || 'desc';

    const [events, total] = await Promise.all([
      db('webhook_events').where({ user_id: userId }).orderBy(sort, order).limit(limit).offset(offset),
      db('webhook_events').where({ user_id: userId }).count('id as count').first(),
    ]);

    return {
      items: events.map((event) => ({
        ...event,
        payload: safeParsePayload(event.payload),
      })),
      total: total ? Number(total.count) : 0,
      page,
      limit,
      totalPages: Math.ceil((total ? Number(total.count) : 0) / limit),
    };
  }

  // 获取所有未发送的 Webhook 事件
  static async findPending(limit: number = 10): Promise<WebhookEvent[]> {
    const events = await db('webhook_events')
      .where({ delivered: false })
      .where('attempts', '<', 3)
      .orderBy('created_at')
      .limit(limit);

    return events.map((event) => ({
      ...event,
      payload: safeParsePayload(event.payload),
    }));
  }

  /**
   * 投递器的候选事件：delivered = false、attempts < maxAttempts、id >= minEventId，按 id 升序。
   * 排序用自增 id 而不是 created_at：同一列取出来可能是毫秒数也可能是文本，不能在 SQL 里比时间。
   * attempts / minAttempts / afterId 用来把「新事件」和「等退避的重试」分成两条流、以及翻页。
   */
  static async findDeliveryCandidates(query: {
    maxAttempts: number;
    minEventId: number;
    limit: number;
    afterId?: number;
    attempts?: number;
    minAttempts?: number;
  }): Promise<WebhookEvent[]> {
    let queryBuilder = db('webhook_events')
      .where({ delivered: false })
      .where('attempts', '<', query.maxAttempts)
      .where('id', '>=', query.minEventId);
    if (query.afterId !== undefined) {
      queryBuilder = queryBuilder.where('id', '>', query.afterId);
    }
    if (query.attempts !== undefined) {
      queryBuilder = queryBuilder.where('attempts', query.attempts);
    }
    if (query.minAttempts !== undefined) {
      queryBuilder = queryBuilder.where('attempts', '>=', query.minAttempts);
    }
    const events = await queryBuilder.orderBy('id', 'asc').limit(query.limit);

    return events.map((event) => ({
      ...event,
      payload: safeParsePayload(event.payload),
    }));
  }

  /**
   * 未投递事件的 id 和创建时间（只取这两列，按 id 升序、从 afterId 之后取一页）。
   * 投递器启动时用它找「年龄窗口内第一条事件」的 id；时间比较在 JS 里做，所以只把原始值带出去。
   */
  static async findUndeliveredIdAndCreatedAt(
    afterId: number,
    limit: number
  ): Promise<Array<{ id: number; created_at: unknown }>> {
    const rows: Array<{ id: number; created_at: unknown }> = await db('webhook_events')
      .select('id', 'created_at')
      .where({ delivered: false })
      .where('id', '>', afterId)
      .orderBy('id', 'asc')
      .limit(limit);

    return rows;
  }

  /** 所有事件（不论是否已投递）里最大的 id；表为空时返回 0 */
  static async maxId(): Promise<number> {
    const row = await db('webhook_events').max('id as max').first();
    const max = row ? (row as { max: number | string | null }).max : null;
    return max === null || max === undefined ? 0 : Number(max);
  }

  /**
   * 放弃投递：attempts 直接写成上限（不再被候选查询选中），delivered 保持 false。
   * 用于用户不存在 / 没配 webhook_url 这类重试也不会成功的事件——不处理的话它们每轮都会被重新选中，
   * 攒多了会把后面排在它们之外（查询有 limit）的新事件饿死。
   */
  static async giveUp(id: number, attempts: number, error: string): Promise<void> {
    await db('webhook_events').where({ id }).update({
      delivered: false,
      attempts,
      last_attempt: new Date(),
      error,
      updated_at: new Date(),
    });
  }

  // 获取所有 Webhook 事件（分页）
  static async findAll(query: PaginationQuery = {}): Promise<PaginatedResponse<WebhookEvent>> {
    const page = parseInt(query.page || '1', 10);
    const limit = parseInt(query.limit || '10', 10);
    const offset = (page - 1) * limit;
    const sort = query.sort || 'created_at';
    const order = query.order || 'desc';

    const [events, total] = await Promise.all([
      db('webhook_events').orderBy(sort, order).limit(limit).offset(offset),
      db('webhook_events').count('id as count').first(),
    ]);

    return {
      items: events.map((event) => ({
        ...event,
        payload: safeParsePayload(event.payload),
      })),
      total: total ? Number(total.count) : 0,
      page,
      limit,
      totalPages: Math.ceil((total ? Number(total.count) : 0) / limit),
    };
  }
}

export default WebhookEventModel;
