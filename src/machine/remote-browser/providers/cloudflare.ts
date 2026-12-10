import { logger } from '@shared/utils/logger.js';
import type {
  RemoteBrowserProvider,
  RemoteCapacityCheck,
  RemoteProviderCreateOptions,
  RemoteProviderSession,
} from '../provider.js';

const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';

export interface CloudflareProviderOptions {
  name: string;
  /** 从进程环境解析出来的账号 ID（值来自 accountIdEnv 指向的环境变量） */
  accountId: string;
  /** 从进程环境解析出来的 API Token（值来自 apiTokenEnv 指向的环境变量），绝不进日志 */
  apiToken: string;
  maxConcurrent: number;
  /** 创建会话时带上的 keep_alive 查询参数（毫秒）：空闲超过它远端会关，最长受云侧上限（20 分钟）约束 */
  keepAliveMs?: number;
  /** 当日（UTC）累计运行分钟数预算；用完就拒绝新会话 */
  dailyBudgetMinutes?: number;
  /** 测试注入用；缺省 global fetch */
  fetchImpl?: typeof fetch;
  /** 测试注入用时钟 */
  now?: () => number;
}

interface CloudflareCreateSessionResponse {
  sessionId?: string;
  webSocketDebuggerUrl?: string;
}

function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Cloudflare Browser Rendering（devtools/browser 端点）provider。
 * 端点硬编码：
 * - 创建  POST   /accounts/<accountId>/browser-rendering/devtools/browser?keep_alive=<ms>
 * - 关闭  DELETE /accounts/<accountId>/browser-rendering/devtools/browser/<sessionId>
 * - 列表  GET    /accounts/<accountId>/browser-rendering/devtools/session
 * 连接和代理透传都要带 Authorization: Bearer 头（见 connectionHeaders）。
 *
 * 计费按会话运行时长：closeSession 时把该会话的运行分钟数累进当日用量，
 * canAccept 检查并发上限和当日预算；用量只在进程内累计，重启归零（对账是后续项）。
 */
export class CloudflareRemoteBrowserProvider implements RemoteBrowserProvider {
  readonly name: string;
  readonly kind = 'cloudflare' as const;
  readonly maxConcurrent: number;

  private readonly accountId: string;
  private readonly apiToken: string;
  private readonly keepAliveMs?: number;
  private readonly dailyBudgetMinutes?: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  /** providerSessionId → 会话启动时刻，closeSession 时累计用量 */
  private readonly sessionStarts = new Map<string, number>();
  private readonly active = new Set<string>();
  /** 当日已用运行分钟数（UTC 日切时清零） */
  private usedMinutesToday = 0;
  private usageDay = utcDay(0);

  constructor(options: CloudflareProviderOptions) {
    this.name = options.name;
    this.accountId = options.accountId;
    this.apiToken = options.apiToken;
    this.maxConcurrent = options.maxConcurrent;
    this.keepAliveMs = options.keepAliveMs;
    this.dailyBudgetMinutes = options.dailyBudgetMinutes;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.usageDay = utcDay(this.now());
  }

  activeCount(): number {
    return this.active.size;
  }

  canAccept(): RemoteCapacityCheck {
    if (this.active.size >= this.maxConcurrent) {
      return { ok: false, reason: `并发已满 (${this.active.size}/${this.maxConcurrent})` };
    }
    if (this.dailyBudgetMinutes !== undefined) {
      // 查询口径也要过日切：跨天后的第一笔判断必须看到「用量已清零」，
      // 否则要等下一次 closeSession 才复位，期间会误拒
      this.rollUsageDayIfNeeded();
      if (this.usedMinutesToday >= this.dailyBudgetMinutes) {
        return {
          ok: false,
          reason: `当日预算已用完 (${this.usedMinutesToday}/${this.dailyBudgetMinutes} 分钟)`,
        };
      }
    }
    return { ok: true };
  }

  async createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession> {
    const params = new URLSearchParams();
    if (this.keepAliveMs && this.keepAliveMs > 0) {
      params.set('keep_alive', String(this.keepAliveMs));
    }
    const query = params.toString();
    const url =
      `${CLOUDFLARE_API_BASE}/accounts/${this.accountId}/browser-rendering/devtools/browser` +
      (query ? `?${query}` : '');

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
    } catch (error: unknown) {
      throw new Error(`[remote-browser:${this.name}] 创建云浏览器会话失败（网络错误）: ${(error as Error).message}`);
    }
    // 响应体可能回显请求内容，错误信息只带状态码，不带 body，避免把敏感内容带进日志
    if (!response.ok) {
      throw new Error(`[remote-browser:${this.name}] 创建云浏览器会话失败: HTTP ${response.status}`);
    }
    const data = (await response.json().catch(() => null)) as CloudflareCreateSessionResponse | null;
    if (!data?.webSocketDebuggerUrl) {
      throw new Error(`[remote-browser:${this.name}] 创建云浏览器会话响应缺少 webSocketDebuggerUrl`);
    }
    const providerSessionId = data.sessionId || options.sessionId;
    this.active.add(providerSessionId);
    this.sessionStarts.set(providerSessionId, this.now());
    logger.info(
      `[remote-browser:${this.name}] 云浏览器会话已创建 (sessionId: ${options.sessionId}, providerSessionId: ${providerSessionId})`
    );
    return { wsEndpoint: data.webSocketDebuggerUrl, providerSessionId };
  }

  async closeSession(providerSessionId: string): Promise<void> {
    this.recordUsageForSession(providerSessionId);
    const url = `${CLOUDFLARE_API_BASE}/accounts/${this.accountId}/browser-rendering/devtools/browser/${encodeURIComponent(
      providerSessionId
    )}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${this.apiToken}` },
      });
    } catch (error: unknown) {
      throw new Error(`[remote-browser:${this.name}] 关闭云浏览器会话失败（网络错误）: ${(error as Error).message}`);
    }
    // 404 = 远端已经没了（空闲被云侧回收、或重复关闭）：当关闭成功
    if (!response.ok && response.status !== 404) {
      throw new Error(`[remote-browser:${this.name}] 关闭云浏览器会话失败: HTTP ${response.status}`);
    }
    logger.info(`[remote-browser:${this.name}] 云浏览器会话已关闭 (providerSessionId: ${providerSessionId})`);
  }

  async listSessions(): Promise<unknown> {
    const url = `${CLOUDFLARE_API_BASE}/accounts/${this.accountId}/browser-rendering/devtools/session`;
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.apiToken}` },
    });
    if (!response.ok) {
      throw new Error(`[remote-browser:${this.name}] 列出云浏览器会话失败: HTTP ${response.status}`);
    }
    return response.json();
  }

  connectionHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiToken}` };
  }

  /** 会话关闭时把运行时长累进当日用量（分钟，向上取整到 0.1 分钟） */
  private recordUsageForSession(providerSessionId: string): void {
    const startedAt = this.sessionStarts.get(providerSessionId);
    this.sessionStarts.delete(providerSessionId);
    this.active.delete(providerSessionId);
    if (startedAt === undefined) return;
    this.rollUsageDayIfNeeded();
    const elapsedMinutes = Math.max(0, (this.now() - startedAt) / 60_000);
    this.usedMinutesToday += Math.round(elapsedMinutes * 10) / 10;
  }

  /** UTC 日切：跨天后把当日用量清零（canAccept 与关闭记账共用同一道） */
  private rollUsageDayIfNeeded(): void {
    const today = utcDay(this.now());
    if (today !== this.usageDay) {
      this.usageDay = today;
      this.usedMinutesToday = 0;
    }
  }
}
