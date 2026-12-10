import { BaseRemoteBrowserProvider } from './provider-base.js';
import { logSessionClosed, logSessionCreated, providerRequest } from './provider-http.js';
import type { ProviderBaseOptions } from './provider-base.js';
import type { RemoteProviderCreateOptions, RemoteProviderSession } from '../provider.js';

const KERNEL_API_BASE = 'https://api.onkernel.com';

/** Kernel 文档：timeout_seconds 合法范围 10–259200 秒 */
const KERNEL_TIMEOUT_SECONDS_MIN = 10;
const KERNEL_TIMEOUT_SECONDS_MAX = 259_200;
/** 未配置 keepAliveMs 时的兜底（Kernel 文档默认值 60 秒） */
const KERNEL_DEFAULT_TIMEOUT_SECONDS = 60;

export interface KernelProviderOptions extends ProviderBaseOptions {
  /** Kernel API key（值来自 apiKeyEnv / apiTokenEnv 指向的环境变量），绝不进日志 */
  apiKey: string;
  /**
   * 保活毫秒数（配置里的 keepAliveMs）：换算成创建请求的 timeout_seconds——
   * Kernel 的这个参数是「进入 standby 起算的删除倒计时」，语义就是保活，范围 10–259200。
   */
  keepAliveMs?: number;
  /** 测试注入用；缺省 global fetch */
  fetchImpl?: typeof fetch;
  /** 测试注入用：单请求超时毫秒数 */
  httpTimeoutMs?: number;
}

interface KernelCreateSessionResponse {
  session_id?: string;
  cdp_ws_url?: string;
}

/**
 * Kernel（kernel.sh）provider（PR-3）。
 * - 创建  POST   /browsers，Bearer 头，body {timeout_seconds, headless: true}
 * - 关闭  DELETE /browsers/{id}（404 = 远端已经没了，当成功）
 * - 列表  GET    /browsers
 * ws 鉴权：jwt 已在返回的 cdp_ws_url 查询参数里，连接和代理透传不用再带头
 *（不实现 connectionHeaders）；所以 cdp_ws_url 绝不打进日志。
 */
export class KernelRemoteBrowserProvider extends BaseRemoteBrowserProvider {
  readonly kind = 'kernel' as const;

  private readonly apiKey: string;
  private readonly keepAliveMs?: number;
  private readonly fetchImpl: typeof fetch;
  private readonly httpTimeoutMs?: number;

  constructor(options: KernelProviderOptions) {
    super(options);
    this.apiKey = options.apiKey;
    this.keepAliveMs = options.keepAliveMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.httpTimeoutMs = options.httpTimeoutMs;
  }

  /** 保活毫秒 → timeout_seconds，夹到 Kernel 的合法范围里（防配置写错被厂商整单拒绝） */
  private timeoutSeconds(): number {
    const seconds = this.keepAliveMs ? Math.round(this.keepAliveMs / 1000) : KERNEL_DEFAULT_TIMEOUT_SECONDS;
    return Math.min(Math.max(seconds, KERNEL_TIMEOUT_SECONDS_MIN), KERNEL_TIMEOUT_SECONDS_MAX);
  }

  async createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession> {
    try {
      const response = await providerRequest(
        this.fetchImpl,
        this.name,
        '创建云浏览器会话',
        `${KERNEL_API_BASE}/browsers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ timeout_seconds: this.timeoutSeconds(), headless: true }),
        },
        { timeoutMs: this.httpTimeoutMs }
      );
      const data = (await response.json()) as KernelCreateSessionResponse | null;
      if (!data?.cdp_ws_url) {
        throw new Error(`[remote-browser:${this.name}] 创建云浏览器会话响应缺少 cdp_ws_url`);
      }
      const providerSessionId = data.session_id || options.sessionId;
      this.trackSessionCreated(providerSessionId);
      this.cooldown.noteSuccess();
      logSessionCreated(this.name, options.sessionId, providerSessionId);
      return { wsEndpoint: data.cdp_ws_url, providerSessionId };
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
      `${KERNEL_API_BASE}/browsers/${encodeURIComponent(providerSessionId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${this.apiKey}` },
      },
      // 404 = 远端已经没了（空闲被回收、或重复关闭）：当关闭成功
      { allowedStatuses: [404], timeoutMs: this.httpTimeoutMs }
    );
    logSessionClosed(this.name, providerSessionId);
  }

  async listSessions(): Promise<unknown> {
    const response = await providerRequest(
      this.fetchImpl,
      this.name,
      '列出云浏览器会话',
      `${KERNEL_API_BASE}/browsers`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.apiKey}` },
      },
      { timeoutMs: this.httpTimeoutMs }
    );
    return response.json();
  }
}
