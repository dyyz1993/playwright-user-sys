import { BaseRemoteBrowserProvider, DEFAULT_MAX_SESSION_SECONDS } from './provider-base.js';
import { logSessionClosed, logSessionCreated, providerRequest } from './provider-http.js';
import type { ProviderBaseOptions } from './provider-base.js';
import type { RemoteProviderCreateOptions, RemoteProviderSession } from '../provider.js';

const BROWSERBASE_API_BASE = 'https://api.browserbase.com/v1';

/** Browserbase 文档：timeout（会话总时长，秒）合法范围 60–21600 */
const BROWSERBASE_TIMEOUT_SECONDS_MIN = 60;
const BROWSERBASE_TIMEOUT_SECONDS_MAX = 21_600;
/** 免费档在亚太的唯一区域；不配置 region 时用它（调度上离用户最近） */
export const BROWSERBASE_DEFAULT_REGION = 'ap-southeast-1';

export interface BrowserbaseProviderOptions extends ProviderBaseOptions {
  /** Browserbase API key（值来自 apiKeyEnv / apiTokenEnv 指向的环境变量），绝不进日志 */
  apiKey: string;
  /** 会话区域；缺省 ap-southeast-1 */
  region?: string;
  /** 会话总时长上限（秒）：换算成创建请求的 timeout，夹到 60–21600 */
  maxSessionSeconds?: number;
  /** 测试注入用；缺省 global fetch */
  fetchImpl?: typeof fetch;
  /** 测试注入用：单请求超时毫秒数 */
  httpTimeoutMs?: number;
}

interface BrowserbaseCreateSessionResponse {
  id?: string;
  connectUrl?: string;
}

/**
 * Browserbase provider（PR-3）。
 * - 创建  POST   /sessions，X-BB-API-Key 头，body {region, timeout, keepAlive: true}
 * - 关闭  POST   /sessions/{id}，body {"status":"REQUEST_RELEASE"}（404 当成功）
 * - 列表  GET    /sessions
 * 连接鉴权：connectUrl 自带凭据，连接和代理透传不用再带头（不实现 connectionHeaders）。
 * keepAlive 必须为 true：不设它时，与厂商的 CDP 连接一断（客户端断开、网关按会话
 * 结束处理）远端会话立刻结束；keepAlive 让客户端断开后厂商会话不立刻结束，
 * 网关的关闭路径才能兜底关掉远端、防止孤儿计费。网关自己目前不做断线重连。
 */
export class BrowserbaseRemoteBrowserProvider extends BaseRemoteBrowserProvider {
  readonly kind = 'browserbase' as const;

  private readonly apiKey: string;
  private readonly region: string;
  private readonly maxSessionSeconds: number;
  private readonly fetchImpl: typeof fetch;
  private readonly httpTimeoutMs?: number;

  constructor(options: BrowserbaseProviderOptions) {
    super(options);
    this.apiKey = options.apiKey;
    this.region = options.region ?? BROWSERBASE_DEFAULT_REGION;
    this.maxSessionSeconds = options.maxSessionSeconds ?? DEFAULT_MAX_SESSION_SECONDS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.httpTimeoutMs = options.httpTimeoutMs;
  }

  /** maxSessionSeconds → timeout，夹到 Browserbase 的合法范围里 */
  private timeoutSeconds(): number {
    return Math.min(Math.max(this.maxSessionSeconds, BROWSERBASE_TIMEOUT_SECONDS_MIN), BROWSERBASE_TIMEOUT_SECONDS_MAX);
  }

  async createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession> {
    try {
      const response = await providerRequest(
        this.fetchImpl,
        this.name,
        '创建云浏览器会话',
        `${BROWSERBASE_API_BASE}/sessions`,
        {
          method: 'POST',
          headers: {
            'X-BB-API-Key': this.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            region: this.region,
            timeout: this.timeoutSeconds(),
            keepAlive: true,
          }),
        },
        { timeoutMs: this.httpTimeoutMs }
      );
      const data = (await response.json()) as BrowserbaseCreateSessionResponse | null;
      if (!data?.connectUrl) {
        throw new Error(`[remote-browser:${this.name}] 创建云浏览器会话响应缺少 connectUrl`);
      }
      const providerSessionId = data.id || options.sessionId;
      this.trackSessionCreated(providerSessionId);
      this.cooldown.noteSuccess();
      logSessionCreated(this.name, options.sessionId, providerSessionId);
      // connectUrl 自带凭据，绝不打进日志
      return { wsEndpoint: data.connectUrl, providerSessionId };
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
      `${BROWSERBASE_API_BASE}/sessions/${encodeURIComponent(providerSessionId)}`,
      {
        method: 'POST',
        headers: {
          'X-BB-API-Key': this.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: 'REQUEST_RELEASE' }),
      },
      // 404 = 远端已经没了：当关闭成功（官方文档没写关不存在会话的返回，按惯例兜住）
      { allowedStatuses: [404], timeoutMs: this.httpTimeoutMs }
    );
    logSessionClosed(this.name, providerSessionId);
  }

  async listSessions(): Promise<unknown> {
    const response = await providerRequest(
      this.fetchImpl,
      this.name,
      '列出云浏览器会话',
      `${BROWSERBASE_API_BASE}/sessions`,
      {
        method: 'GET',
        headers: { 'X-BB-API-Key': this.apiKey },
      },
      { timeoutMs: this.httpTimeoutMs }
    );
    return response.json();
  }
}
