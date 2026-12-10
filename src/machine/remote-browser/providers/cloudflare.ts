import { logger } from '@shared/utils/logger.js';
import { BaseRemoteBrowserProvider } from './provider-base.js';
import { logSessionCreated, providerRequest } from './provider-http.js';
import type { ProviderBaseOptions } from './provider-base.js';
import type { RemoteProviderCreateOptions, RemoteProviderSession } from '../provider.js';

const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';

export interface CloudflareProviderOptions extends ProviderBaseOptions {
  /** 从进程环境解析出来的账号 ID（值来自 accountIdEnv 指向的环境变量） */
  accountId: string;
  /** 从进程环境解析出来的 API Token（值来自 apiTokenEnv 指向的环境变量），绝不进日志 */
  apiToken: string;
  /** 创建会话时带上的 keep_alive 查询参数（毫秒）：空闲超过它远端会关，最长受云侧上限（20 分钟）约束 */
  keepAliveMs?: number;
  /** 测试注入用；缺省 global fetch */
  fetchImpl?: typeof fetch;
}

interface CloudflareCreateSessionResponse {
  sessionId?: string;
  webSocketDebuggerUrl?: string;
}

/**
 * Cloudflare Browser Rendering（devtools/browser 端点）provider。
 * 端点硬编码：
 * - 创建  POST   /accounts/<accountId>/browser-rendering/devtools/browser?keep_alive=<ms>
 * - 关闭  DELETE /accounts/<accountId>/browser-rendering/devtools/browser/<sessionId>
 * - 列表  GET    /accounts/<accountId>/browser-rendering/devtools/session
 * 连接和代理透传都要带 Authorization: Bearer 头（见 connectionHeaders）。
 *
 * 计费按会话运行时长：closeSession 时把该会话的运行分钟数累进当日用量（基类记账），
 * canAccept 依次检查失败冷却 → 并发上限 → 当日预算；用量只在进程内累计，重启归零（对账是后续项）。
 * 失败冷却（PR-3）：createSession 失败（额度用完的 429、5xx、鉴权失效）时短暂冷却，
 * 免得连续失败把整台网关送进管理端的启动失败熔断；逻辑在 provider-cooldown.ts，各家共用。
 */
export class CloudflareRemoteBrowserProvider extends BaseRemoteBrowserProvider {
  readonly kind = 'cloudflare' as const;

  private readonly accountId: string;
  private readonly apiToken: string;
  private readonly keepAliveMs?: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: CloudflareProviderOptions) {
    super(options);
    this.accountId = options.accountId;
    this.apiToken = options.apiToken;
    this.keepAliveMs = options.keepAliveMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession> {
    try {
      const params = new URLSearchParams();
      if (this.keepAliveMs && this.keepAliveMs > 0) {
        params.set('keep_alive', String(this.keepAliveMs));
      }
      const query = params.toString();
      const url =
        `${CLOUDFLARE_API_BASE}/accounts/${this.accountId}/browser-rendering/devtools/browser` +
        (query ? `?${query}` : '');

      const response = await providerRequest(this.fetchImpl, this.name, '创建云浏览器会话', url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      const data = (await response.json()) as CloudflareCreateSessionResponse | null;
      if (!data?.webSocketDebuggerUrl) {
        throw new Error(`[remote-browser:${this.name}] 创建云浏览器会话响应缺少 webSocketDebuggerUrl`);
      }
      const providerSessionId = data.sessionId || options.sessionId;
      this.trackSessionCreated(providerSessionId);
      this.cooldown.noteSuccess();
      logSessionCreated(this.name, options.sessionId, providerSessionId);
      return { wsEndpoint: data.webSocketDebuggerUrl, providerSessionId };
    } catch (error: unknown) {
      this.cooldown.noteFailure(error);
      throw error;
    }
  }

  async closeSession(providerSessionId: string): Promise<void> {
    // 先记本地账（活跃数回落 + 当日预算）：远端关闭失败也不能漏计
    this.trackSessionClosed(providerSessionId);
    await providerRequest(
      this.fetchImpl,
      this.name,
      '关闭云浏览器会话',
      `${CLOUDFLARE_API_BASE}/accounts/${this.accountId}/browser-rendering/devtools/browser/${encodeURIComponent(
        providerSessionId
      )}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${this.apiToken}` },
      },
      // 404 = 远端已经没了（空闲被云侧回收、或重复关闭）：当关闭成功
      { allowedStatuses: [404] }
    );
    logger.info(`[remote-browser:${this.name}] 云浏览器会话已关闭 (providerSessionId: ${providerSessionId})`);
  }

  async listSessions(): Promise<unknown> {
    const response = await providerRequest(
      this.fetchImpl,
      this.name,
      '列出云浏览器会话',
      `${CLOUDFLARE_API_BASE}/accounts/${this.accountId}/browser-rendering/devtools/session`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.apiToken}` },
      }
    );
    return response.json();
  }

  connectionHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiToken}` };
  }
}
