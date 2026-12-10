import { Knex } from 'knex';
import { SessionCreateOptions, SessionStatus } from '@shared/types/index.js';
import { SessionRow } from '@shared/types/tables.js';
import { logger } from '@shared/utils/logger.js';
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
  /** 会话落在哪类机器（启动成功时的快照，机器被删也不丢） */
  backend_type?: string;
  /** 远程会话的 provider 名 / 厂商会话 id；本地会话写 null */
  remote_provider?: string | null;
  remote_session_id?: string | null;
}

export interface SessionFilterOptions {
  status?: string;
  userId?: number;
  startDate?: Date;
  endDate?: Date;
  /** 按机器筛选：只看这台机器的会话（含已结束 / 异常的历史会话） */
  machineId?: string;
  /** 搜索：会话 ID 前缀匹配，或所属用户的用户名 / 邮箱包含关键字（路由层已 trim，空串不会传进来） */
  search?: string;
}

/** 会话列表行带出的关联字段（LEFT JOIN users / machines）：键一定出现，值可以为 null */
export interface SessionRelationColumns {
  username: string | null;
  machine_name: string | null;
  machine_ip: string | null;
  machine_proxy_port: number | null;
}

export type SessionListItemWithMachine = Session & SessionRelationColumns;

/**
 * backend_type / remote_provider 列的展示值：列是 NOT NULL DEFAULT 'local'，理论上不会是 NULL，
 * 但 ensureColumns 补列之前的语义按「本地」兜底，remoteProvider 的 NULL 如实透传
 */
function cloudSnapshotFields(raw: SessionDbRow): { backendType: string; remoteProvider: string | null } {
  return {
    backendType: typeof raw.backend_type === 'string' && raw.backend_type !== '' ? raw.backend_type : 'local',
    remoteProvider:
      raw.remote_provider === undefined || raw.remote_provider === null ? null : String(raw.remote_provider),
  };
}

/**
 * 在 parseSessionOptions 的结果上把 join 出来的关联列补回去。
 * parseSessionOptions 本身只管会话自己的字段（别的调用方不要这四列），列表 / 详情在这里拼装。
 */
export function attachRelationColumns(raw: SessionDbRow): SessionListItemWithMachine {
  const proxyPort = raw.machine_proxy_port;
  return {
    ...parseSessionOptions(raw),
    ...cloudSnapshotFields(raw),
    username: raw.username === undefined || raw.username === null ? null : String(raw.username),
    machine_name: raw.machine_name === undefined || raw.machine_name === null ? null : String(raw.machine_name),
    machine_ip: raw.machine_ip === undefined || raw.machine_ip === null ? null : String(raw.machine_ip),
    machine_proxy_port: proxyPort === undefined || proxyPort === null ? null : Number(proxyPort),
  };
}

type SessionDbRow = SessionRow & Record<string, unknown>;

/**
 * 读库用的 options schema：已知字段按 sessionOptionsSchema 校验，未知字段原样保留。
 * 这是读自己写进库里的数据，不是外部输入——历史行里可能还有旧版本写入的字段（比如已移除的 userDataDir），
 * 读的时候不能把它们抹掉。
 */
const storedSessionOptionsSchema = sessionOptionsSchema.unwrap().passthrough();

/**
 * options 是 JSON 列：解析出来是 unknown，过 schema 之后才能当 SessionCreateOptions 用。
 * - JSON 解析失败、或者根本不是对象（数组 / 数字）：返回 null，和原来 JSON.parse 失败的行为一致
 * - 已知字段的取值不合当前 schema：保持读库的原有行为原样返回（只告警），不把数据变成 null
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

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  const result = storedSessionOptionsSchema.safeParse(parsed);
  if (result.success) return result.data;

  logger.warn(`session.options 列的取值不符合当前 schema (sessionId: ${String(raw.id)})，按原样返回`, {
    issues: result.error.issues,
  });
  return parsed as SessionCreateOptions;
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
    backend_type: raw.backend_type,
    remote_provider: raw.remote_provider,
    remote_session_id: raw.remote_session_id,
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
    backend_type: raw.backend_type,
    remote_provider: raw.remote_provider,
    remote_session_id: raw.remote_session_id,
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
