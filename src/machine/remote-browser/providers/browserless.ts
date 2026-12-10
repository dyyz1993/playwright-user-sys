import { randomUUID } from 'node:crypto';
import { BaseRemoteBrowserProvider, DEFAULT_MAX_SESSION_SECONDS } from './provider-base.js';
import { logSessionClosed, logSessionCreated } from './provider-http.js';
import type { ProviderBaseOptions } from './provider-base.js';
import type { RemoteProviderCreateOptions, RemoteProviderSession } from '../provider.js';

/** 免费档的默认区域（旧金山）；配置里可用 wsBaseUrlEnv 指向的环境变量覆盖 */
export const BROWSERLESS_DEFAULT_HOST = 'production-sfo.browserless.io';

export interface BrowserlessProviderOptions extends ProviderBaseOptions {
  /** Browserless token（值来自 apiKeyEnv / apiTokenEnv 指向的环境变量），拼进 ws 地址，绝不进日志 */
  apiKey: string;
  /**
   * Browserless 主机（如 production-sfo.browserless.io）。
   * 缺省用默认区域；万一带上了协议前缀或尾部斜杠也剥掉，容错配置写法。
   */
  host?: string;
  /**
   * 会话总时长上限（秒）：换算成 ws 地址上的 timeout 查询参数（毫秒），
   * 到时 Browserless 自己断开连接。
   */
  maxSessionSeconds?: number;
}

/**
 * Browserless provider（PR-3）。这家和其它厂商模型不同：没有创建 / 关闭 / 列表 API，
 * 直连 `wss://<主机>/chromium?token=<key>&timeout=<毫秒>` 就算创建了会话。
 * - createSession 退化成拼地址，providerSessionId 自己生成（uuid，活跃计数和预算记账用）；
 * - closeSession 是空操作（断开连接即结束），只做本地记账；
 * - token 在地址查询参数里，所以这个地址绝不能出现在任何日志 / 错误里。
 */
export class BrowserlessRemoteBrowserProvider extends BaseRemoteBrowserProvider {
  readonly kind = 'browserless' as const;

  private readonly apiKey: string;
  private readonly host: string;
  private readonly maxSessionSeconds: number;

  constructor(options: BrowserlessProviderOptions) {
    super(options);
    this.apiKey = options.apiKey;
    this.host = normalizeBrowserlessHost(options.host ?? BROWSERLESS_DEFAULT_HOST);
    this.maxSessionSeconds = options.maxSessionSeconds ?? DEFAULT_MAX_SESSION_SECONDS;
  }

  /** 拼直连地址。含 token，只存在于返回值里（remote-launch 拿去 connect），不打日志 */
  private buildEndpoint(): string {
    const params = new URLSearchParams({
      token: this.apiKey,
      // timeout 是毫秒（文档示例 &timeout=300000）
      timeout: String(this.maxSessionSeconds * 1000),
    });
    return `wss://${this.host}/chromium?${params.toString()}`;
  }

  async createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession> {
    // 没有远端请求可失败：登记活跃计数就算创建成功
    const providerSessionId = randomUUID();
    this.trackSessionCreated(providerSessionId);
    this.cooldown.noteSuccess();
    logSessionCreated(this.name, options.sessionId, providerSessionId);
    return { wsEndpoint: this.buildEndpoint(), providerSessionId };
  }

  async closeSession(providerSessionId: string): Promise<void> {
    // 没有关闭 API：断开 ws 连接即结束，这里只做本地记账（活跃数 + 当日预算）
    this.trackSessionClosed(providerSessionId);
    logSessionClosed(this.name, providerSessionId);
  }
}

/** 剥掉可能误配的协议前缀和尾部斜杠，只留主机名 */
export function normalizeBrowserlessHost(rawHost: string): string {
  return rawHost
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^wss?:\/\//i, '')
    .replace(/\/+$/, '');
}
