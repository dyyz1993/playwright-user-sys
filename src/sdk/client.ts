import fetch from 'node-fetch';
import { z } from 'zod';
import { SessionCreateOptions, SessionStatus } from '@shared/types/index.js';
import { createSessionRequestSchema } from '../schemas/session.schema.js';
import type { SessionInfo } from './types.js';
import { Session } from './session.js';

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

      try {
        const errorData = await response.json();
        if (errorData.error) {
          errorMessage = errorData.error;
        }
      } catch {
        // Intentionally empty — use default errorMessage if response body is not JSON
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
