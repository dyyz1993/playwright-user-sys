import { Knex } from 'knex';
import { SessionCreateOptions, SessionStatus } from '@shared/types/index.js';
import { SessionRow } from '@shared/types/tables.js';
import { sessionOptionsSchema } from '../../schemas/session.schema.js';

export interface Session extends Omit<
  SessionRow,
  'options' | 'start_time' | 'end_time' | 'disconnected_at' | 'last_activity' | 'created_at' | 'updated_at'
> {
  options: SessionCreateOptions | null;
  start_time: Date | null;
  end_time: Date | null;
  disconnected_at: Date | null;
  last_activity: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface CreateSessionInput {
  user_id: number;
  machine_id?: string;
  port?: number;
  options?: SessionCreateOptions;
}

export interface UpdateSessionInput {
  machine_id?: string;
  port?: number;
  status?: SessionStatus;
  start_time?: Date;
  end_time?: Date;
  disconnected_at?: Date;
  duration?: number;
  credits_used?: number;
  screenshot_url?: string;
  last_activity?: Date;
  error_message?: string;
}

export interface SessionFilterOptions {
  status?: string;
  userId?: number;
  startDate?: Date;
  endDate?: Date;
}

type SessionDbRow = SessionRow & Record<string, unknown>;

/** options 是 JSON 列：解析出来是 unknown，要过 sessionOptionsSchema 才能当 SessionCreateOptions 用。
 * JSON 解析失败、或者结构不是会话 options（比如是个数组 / 数字）都返回 null，和原来 JSON.parse 失败的行为一致。
 */
function parseOptionsField(raw: SessionDbRow): SessionCreateOptions | null {
  if (!raw.options) return null;

  let parsed: unknown;
  if (typeof raw.options === 'string') {
    try {
      parsed = JSON.parse(raw.options);
    } catch {
      // 列里存的不是合法 JSON：按"没有 options"处理
      return null;
    }
  } else {
    parsed = raw.options;
  }

  const result = sessionOptionsSchema.safeParse(parsed);
  if (!result.success || result.data === null) return null;
  return result.data;
}

function toDate(v: unknown): Date | null {
  if (!v) return null;
  return new Date(v as string | Date);
}

function toRequiredDate(v: unknown): Date {
  return v ? new Date(v as string | Date) : new Date();
}

export function parseSessionOptions(raw: SessionDbRow): Session {
  return {
    id: raw.id,
    user_id: raw.user_id,
    machine_id: raw.machine_id,
    port: raw.port,
    status: raw.status,
    options: parseOptionsField(raw),
    start_time: toDate(raw.start_time),
    end_time: toDate(raw.end_time),
    disconnected_at: toDate(raw.disconnected_at),
    duration: raw.duration,
    credits_used: raw.credits_used,
    screenshot_url: raw.screenshot_url,
    last_activity: toDate(raw.last_activity),
    error_message: raw.error_message,
    created_at: toRequiredDate(raw.created_at),
    updated_at: toRequiredDate(raw.updated_at),
  };
}

export function parseSessionRowWithDates(raw: SessionDbRow): Session {
  return {
    id: raw.id,
    user_id: raw.user_id,
    machine_id: raw.machine_id,
    port: raw.port,
    status: raw.status,
    options: parseOptionsField(raw),
    start_time: toDate(raw.start_time),
    end_time: toDate(raw.end_time),
    disconnected_at: toDate(raw.disconnected_at),
    duration: raw.duration,
    credits_used: raw.credits_used,
    screenshot_url: raw.screenshot_url,
    last_activity: toDate(raw.last_activity),
    error_message: raw.error_message,
    created_at: toRequiredDate(raw.created_at),
    updated_at: toRequiredDate(raw.updated_at),
  };
}

export type { Knex };
