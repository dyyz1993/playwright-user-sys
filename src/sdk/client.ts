import fetch from 'node-fetch';
import { z } from 'zod';
import { SessionCreateOptions, SessionStatus } from '@shared/types/index.js';
import { createSessionRequestSchema } from '../schemas/session.schema.js';
import type { SessionInfo } from './types.js';
import { Session } from './session.js';
import {
  SESSION_ENDED_KIND,
  SESSION_ENDED_HEADER,
  SESSION_STATUS_HEADER,
  SESSION_REASON_HEADER,
  isSessionEndedUpgrade,
  sessionEndedFromResponse,
  type SessionEndedSignal,
} from '@shared/utils/session-ended.js';

export { Session } from './session.js';
export { RemoteBrowserClient, ViewerRequestFailure } from './viewer.js';
export type {
  RemoteBrowserClientOptions,
  ViewerClientStatus,
  ViewerRequestError,
  WebSocketFactory,
  WebSocketLike,
} from './viewer.js';
export type {
  CoordinatePayload,
  EventsClientMessage,
  EventsServerEvent,
  KeyEventPayload,
  RequestId,
  StreamFramePayload,
  StreamStatsPayload,
  ViewerClip,
  ViewerResponse,
  ViewerResponseData,
  ViewerSessionConfig,
  ViewerTab,
  WheelPayload,
} from '../shared/ws-protocol.js';
export type { UploadFileOptions, UploadUrlOptions, UploadResult, SessionInfo } from './types.js';

// SDK 是给调用方用的库：公开入参在发请求前先在本地校验，不合法直接抛 ZodError
const clientOptionsSchema = z.object({
  apiKey: z.string().refine((value) => value.trim().length > 0, 'apiKey 不能为空'),
  baseUrl: z
    .string()
    .url('baseUrl 必须是合法的 URL')
    .refine((value) => /^https?:\/\//i.test(value), 'baseUrl 必须是 http(s) 地址')
    .optional(),
});

/** create() 的入参 = REST 建会话请求体（顶层 strict：不支持的启动参数在本地就报错） */
const sessionCreateInputSchema = createSessionRequestSchema.optional();

// list 的分页参数：正整数，limit 上限与服务端列表接口一致
const sessionListParamsSchema = z.object({
  page: z.number().int('page 必须是整数').positive('page 必须是正整数'),
  limit: z.number().int('limit 必须是整数').positive('limit 必须是正整数').max(100, 'limit 不能超过 100'),
});

/**
 * 会话数据接口（API 返回的原始数据）
 */
export interface SessionData {
  id: string;
  status: SessionStatus;
  machine_id?: string;
  port?: number;
  options?: SessionCreateOptions;
  start_time?: string;
  end_time?: string;
  duration?: number;
  screenshot_url?: string;
  created_at: string;
  updated_at?: string;
  browserWSEndpoint?: string;
  directUrl?: string;
}

/**
 * 请求失败时抛的错误：文案用服务端的 error，另带 HTTP 状态码；
 * 503（并发已满 / 都过载）这类「稍后重试」的响应还带 Retry-After（秒）
 */
export interface ApiRequestError extends Error {
  status: number;
  retryAfterSeconds?: number;
}

export function isApiRequestError(error: unknown): error is ApiRequestError {
  return error instanceof Error && typeof (error as { status?: unknown }).status === 'number';
}

function toRequestError(
  response: { status: number; headers: { get(name: string): string | null } },
  message: string
): ApiRequestError {
  const error = new Error(message) as ApiRequestError;
  error.status = response.status;
  const retryAfter = Number(response.headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    error.retryAfterSeconds = retryAfter;
  }
  return error;
}

/**
 * 会话已经结束、不能再用这个 sessionId 了（issue #108）。
 *
 * 服务端在握手阶段对「已结束的会话」回 410 Gone + `X-Session-Ended` 头，两条接入路径（机器端代理、
 * 管理端 /ws/connect）用同一套约定。**拿到它就不要重连**——浏览器已经不在了，重连多少次都是 410；
 * 正确做法是重新建会话。其它错误（连接被拒、超时、5xx）的重试行为不变。
 *
 * - `kind`：`session_not_found`（服务端不认识这个 id）或 `session_ended`（会话已是终态）
 * - `sessionStatus`：终态（`expired` / `error` / `completed` / 超过保活期的 `disconnected`），服务端给了才有
 * - `reason`：结束原因，服务端给了才有
 * - `status`：HTTP 状态码（410），和 ApiRequestError 一致
 */
export class SessionEndedError extends Error {
  readonly kind: SessionEndedSignal['kind'];
  readonly sessionStatus?: string;
  readonly reason?: string;
  readonly sessionId?: string;
  readonly status: number;

  constructor(signal: SessionEndedSignal, message: string) {
    super(message);
    this.name = 'SessionEndedError';
    this.kind = signal.kind;
    this.status = 410;
    if (signal.status) this.sessionStatus = signal.status;
    if (signal.reason) this.reason = signal.reason;
    if (signal.sessionId) this.sessionId = signal.sessionId;
  }
}

export function isSessionEndedError(error: unknown): error is SessionEndedError {
  return error instanceof SessionEndedError;
}

/**
 * 判断一次 WebSocket 升级请求的响应是不是「会话已结束」：状态码 410，或带了约定的 `X-Session-Ended` 头
 * （中间代理改写了状态码时头还在）。`sessionEndedFromResponse` 再从头里读出终态和原因。
 */
export { isSessionEndedUpgrade, sessionEndedFromResponse, SESSION_ENDED_HEADER };

function isSessionEndedKind(value: unknown): value is SessionEndedSignal['kind'] {
  return value === SESSION_ENDED_KIND.NOT_FOUND || value === SESSION_ENDED_KIND.ENDED;
}

/**
 * REST 响应里的「会话已结束」信号：以 `X-Session-Ended` 头为准，头被中间代理剥掉时退回正文里的 error。
 * 两个都没有就不是（别的接口也可能回 410，那是普通请求错误）。
 */
function readSessionEndedSignal(
  getHeader: (name: string) => string | null,
  bodyKind?: SessionEndedSignal['kind']
): SessionEndedSignal | null {
  const headerKind = getHeader(SESSION_ENDED_HEADER);
  const kind = isSessionEndedKind(headerKind) ? headerKind : bodyKind;
  if (!kind) return null;
  const signal: SessionEndedSignal = { kind };
  const sessionStatus = getHeader(SESSION_STATUS_HEADER);
  if (sessionStatus) signal.status = sessionStatus as SessionEndedSignal['status'];
  const reason = getHeader(SESSION_REASON_HEADER);
  if (reason) signal.reason = reason;
  const sessionId = getHeader('X-Session-Id');
  if (sessionId) signal.sessionId = sessionId;
  return signal;
}

/**
 * 分页响应接口
 */
export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/**
 * Playwright 用户管理系统客户端
 */
export class Client {
  private apiKey: string;
  private baseUrl: string;

  /**
   * 创建客户端实例
   */
  constructor(options: { apiKey: string; baseUrl?: string }) {
    const parsed = clientOptionsSchema.parse(options);
    this.apiKey = parsed.apiKey;
    this.baseUrl = parsed.baseUrl || 'http://localhost:3000';

    // 创建会话管理器
    this.sessions = new SessionManager(this);
  }

  /**
   * 会话管理器
   */
  public sessions: SessionManager;

  /**
   * 发送 API 请求
   * @param method HTTP方法
   * @param path API路径
   * @param body 请求体
   * @returns 响应数据
   */
  async request<T = unknown>(
    method: string,
    path: string,
    body?: unknown
  ): Promise<{ success: boolean; data: T; message?: string }> {
    const url = `${this.baseUrl}${path}`;

    const options: { method: string; headers: Record<string, string>; body?: string } = {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
      },
    };

    if (body) {
      options.body = JSON.stringify(body);
    }

    const response = await fetch(url, options);

    if (!response.ok) {
      let errorMessage = `API 请求失败: ${response.status} ${response.statusText}`;
      const errorBody: { error?: unknown; message?: unknown } = await response.json().catch(() => null);
      if (typeof errorBody?.error === 'string' && errorBody.error) {
        errorMessage = errorBody.error;
      }

      // 410 + 约定的头（或正文里的约定值）= 会话已结束：抛专门的错误，调用方据此停止重连、重新建会话
      if (response.status === 410) {
        const bodyKind: SessionEndedSignal['kind'] | undefined = isSessionEndedKind(errorBody?.error)
          ? errorBody.error
          : undefined;
        const signal = readSessionEndedSignal((name: string) => response.headers.get(name), bodyKind);
        if (signal) {
          const bodyMessage = typeof errorBody?.message === 'string' ? errorBody.message : '';
          throw new SessionEndedError(signal, bodyMessage || errorMessage);
        }
      }

      throw toRequestError(response, errorMessage);
    }

    return response.json();
  }
}

/**
 * 会话管理器
 */
export class SessionManager {
  private client: Client;

  constructor(client: Client) {
    this.client = client;
  }

  /**
   * 创建会话
   * @param options 会话创建选项
   * @returns 创建的会话信息
   */
  async create(options?: SessionCreateOptions): Promise<SessionData> {
    // 不支持的启动参数（比如 --no-sandbox）、拼错的字段名在这里就抛 ZodError，不用等服务端回 400
    const parsed = sessionCreateInputSchema.parse(options);
    const response = await this.client.request<SessionData>('POST', '/api/sessions', parsed);
    return response.data;
  }

  /**
   * 创建会话并返回 Session 实例（支持文件上传等操作）
   */
  async createAndConnect(options?: SessionCreateOptions): Promise<Session> {
    const data = await this.create(options);
    return new Session(this.client['baseUrl'], this.client['apiKey'], data as unknown as SessionInfo);
  }

  /**
   * 获取会话信息
   */
  async get(sessionId: string): Promise<SessionData> {
    const response = await this.client.request<SessionData>('GET', `/api/sessions/${sessionId}`);
    return response.data;
  }

  /**
   * 获取所有会话
   */
  async list(page: number = 1, limit: number = 10): Promise<SessionData[]> {
    const params = sessionListParamsSchema.parse({ page, limit });
    const response = await this.client.request<SessionData[]>(
      'GET',
      `/api/sessions?page=${params.page}&limit=${params.limit}`
    );
    return response.data;
  }

  /**
   * 释放会话
   * @param sessionId 会话ID
   * @returns 释放结果
   */
  async release(sessionId: string): Promise<{ id: string; status: SessionStatus; duration?: number }> {
    const response = await this.client.request<{ id: string; status: SessionStatus; duration?: number }>(
      'POST',
      `/api/sessions/${sessionId}/release`
    );
    return response.data;
  }

  /**
   * 获取会话的截图
   * @param sessionId 会话ID
   * @returns 截图 URL
   */
  async getScreenshot(sessionId: string): Promise<{ screenshot_url: string }> {
    const response = await this.client.request<{ screenshot_url: string }>(
      'GET',
      `/api/sessions/${sessionId}/screenshot`
    );
    return response.data;
  }
}

export default Client;
