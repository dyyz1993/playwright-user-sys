import { BaseRemoteBrowserProvider, DEFAULT_MAX_SESSION_SECONDS } from './provider-base.js';
import { logSessionClosed, logSessionCreated, providerRequest } from './provider-http.js';
import type { ProviderBaseOptions } from './provider-base.js';
import type { RemoteProviderCreateOptions, RemoteProviderSession } from '../provider.js';

const HYPERBROWSER_API_BASE = 'https://api.hyperbrowser.ai/api';

/** Hyperbrowser 文档：timeoutMinutes 合法范围 1–720 */
const HYPERBROWSER_TIMEOUT_MINUTES_MAX = 720;

export interface HyperbrowserProviderOptions extends ProviderBaseOptions {
  /** Hyperbrowser API key（值来自 apiKeyEnv / apiTokenEnv 指向的环境变量），绝不进日志 */
  apiKey: string;
  /** 会话区域；缺省不传（走厂商默认 us） */
  region?: string;
  /** 会话总时长上限（秒）：向下取整成创建请求的 timeoutMinutes（1–720） */
  maxSessionSeconds?: number;
  /** 测试注入用；缺省 global fetch */
  fetchImpl?: typeof fetch;
  /** 测试注入用：单请求超时毫秒数 */
  httpTimeoutMs?: number;
}

interface HyperbrowserCreateSessionResponse {
  id?: string;
  wsEndpoint?: string;
}

/**
 * 给 ws 地址追加一个查询参数。已带查询参数（或有悬空的 ? / &）时用 & 衔接，
 * 不然会把 keepAlive=true 拼进上一个参数的值里。
 */
export function appendQueryParam(endpoint: string, key: string, value: string): string {
  const separator = endpoint.includes('?') ? (/[?&]$/.test(endpoint) ? '' : '&') : '?';
  return `${endpoint}${separator}${key}=${value}`;
}

/**
 * Hyperbrowser provider（PR-3）。
 * - 创建  POST  /session，x-api-key 头，body {timeoutMinutes, region?, useStealth: false}
 * - 关闭  PUT   /session/{id}/stop（官方明确幂等；404 当成功）
 * - 列表  GET   /sessions
 * 连接鉴权：wsEndpoint 预授权，连接和代理透传不用带 key（不实现 connectionHeaders）。
 * 给 wsEndpoint 追加 keepAlive=true：不设它时，与厂商的 CDP 连接一断（客户端断开、
 * 网关按会话结束处理）会话立即停；keepAlive 让客户端断开后厂商会话不立刻结束，
 * 网关的关闭路径才能兜底停掉远端、防止孤儿计费。网关自己目前不做断线重连。
 *
 * 免费档实测（真实账号，2026-12）：每月 5,000 credits（月刷新）、1 个并发浏览器、
 * 无需绑卡——每多一个并发要升级档位，配置示例里免费档 maxConcurrent 填 1。
 */
export class HyperbrowserRemoteBrowserProvider extends BaseRemoteBrowserProvider {
  readonly kind = 'hyperbrowser' as const;

  private readonly apiKey: string;
  private readonly region?: string;
  private readonly maxSessionSeconds: number;
  private readonly fetchImpl: typeof fetch;
  private readonly httpTimeoutMs?: number;

  constructor(options: HyperbrowserProviderOptions) {
    super(options);
    this.apiKey = options.apiKey;
    this.region = options.region;
    this.maxSessionSeconds = options.maxSessionSeconds ?? DEFAULT_MAX_SESSION_SECONDS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.httpTimeoutMs = options.httpTimeoutMs;
  }

  /**
   * maxSessionSeconds → timeoutMinutes。向下取整保证不超过配置的上限
   *（向上取整会让厂商把会话留得比配置的更久），最小 1（厂商下限）。
   */
  private timeoutMinutes(): number {
    return Math.min(Math.max(Math.floor(this.maxSessionSeconds / 60), 1), HYPERBROWSER_TIMEOUT_MINUTES_MAX);
  }

  async createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession> {
    try {
      const body: Record<string, unknown> = {
        timeoutMinutes: this.timeoutMinutes(),
        // 反检测走我们自己的页面级注入（anti-detection script + 指纹），不用厂商的
        useStealth: false,
      };
      if (this.region) {
        body.region = this.region;
      }
      const response = await providerRequest(
        this.fetchImpl,
        this.name,
        '创建云浏览器会话',
        `${HYPERBROWSER_API_BASE}/session`,
        {
          method: 'POST',
          headers: {
            'x-api-key': this.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
        { timeoutMs: this.httpTimeoutMs }
      );
      const data = (await response.json()) as HyperbrowserCreateSessionResponse | null;
      if (!data?.wsEndpoint) {
        throw new Error(`[remote-browser:${this.name}] 创建云浏览器会话响应缺少 wsEndpoint`);
      }
      const providerSessionId = data.id || options.sessionId;
      this.trackSessionCreated(providerSessionId);
      this.cooldown.noteSuccess();
      logSessionCreated(this.name, options.sessionId, providerSessionId);
      // wsEndpoint 预授权（jwt 可能就在查询参数里），绝不打进日志
      return { wsEndpoint: appendQueryParam(data.wsEndpoint, 'keepAlive', 'true'), providerSessionId };
    } catch (error: unknown) {
      this.cooldown.noteFailure(error);
      throw error;
    }
  }

  async closeSession(providerSessionId: string): Promise<void> {
    // 先记本地账：远端关闭失败也不能漏计当日预算
    this.trackSessionClosed(providerSessionId);
    await providerRequest(
      this.fetchImpl,
      this.name,
      '关闭云浏览器会话',
      `${HYPERBROWSER_API_BASE}/session/${encodeURIComponent(providerSessionId)}/stop`,
      {
        method: 'PUT',
        headers: { 'x-api-key': this.apiKey },
      },
      // 404 = 远端已经没了：当关闭成功
      { allowedStatuses: [404], timeoutMs: this.httpTimeoutMs }
    );
    logSessionClosed(this.name, providerSessionId);
  }

  async listSessions(): Promise<unknown> {
    const response = await providerRequest(
      this.fetchImpl,
      this.name,
      '列出云浏览器会话',
      `${HYPERBROWSER_API_BASE}/sessions`,
      {
        method: 'GET',
        headers: { 'x-api-key': this.apiKey },
      },
      { timeoutMs: this.httpTimeoutMs }
    );
    return response.json();
  }
}
