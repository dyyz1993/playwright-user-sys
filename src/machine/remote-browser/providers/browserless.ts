import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { BaseRemoteBrowserProvider } from './provider-base.js';
import {
  PROVIDER_HTTP_TIMEOUT_MS,
  RemoteProviderHttpError,
  logSessionClosed,
  logSessionCreated,
  sanitizeNetworkErrorMessage,
} from './provider-http.js';
import type { ProviderBaseOptions } from './provider-base.js';
import type { RemoteProviderCreateOptions, RemoteProviderSession } from '../provider.js';

/** 免费档的默认区域（旧金山）；配置里可用 wsBaseUrlEnv 指向的环境变量覆盖 */
export const BROWSERLESS_DEFAULT_HOST = 'production-sfo.browserless.io';
/**
 * 免费档单会话硬上限 2 分钟（实测：timeout 超过它，Browserless 在 ws 握手阶段
 * 直接拒绝 HTTP 400）；所以这家不填 maxSessionSeconds 时默认 120，而不是其它
 * kind 的 600。显式配置更大的值（付费档）会被尊重，不做硬夹取。
 */
export const BROWSERLESS_DEFAULT_MAX_SESSION_SECONDS = 120;

/** 握手预检需要的最小 socket 接口（ws 的 WebSocket 结构上兼容） */
export interface ProviderWsSocket {
  on(event: 'open', listener: () => void): unknown;
  on(
    event: 'unexpected-response',
    listener: (
      request: unknown,
      response: { statusCode?: number; headers?: Record<string, string | string[] | undefined> }
    ) => void
  ): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  /** 正常关掉刚建立的连接（预检连上即断） */
  close(): void;
  /** 硬断（握手失败 / 超时用） */
  terminate(): void;
}

export type ProviderWsFactory = (url: string) => ProviderWsSocket;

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
   * 到时 Browserless 自己断开连接。缺省 120（免费档上限，见上）。
   */
  maxSessionSeconds?: number;
  /** 测试注入用：单次预检的超时毫秒数（缺省与其它家的 HTTP 超时一致，15 秒） */
  httpTimeoutMs?: number;
  /** 测试注入用；缺省真实 ws WebSocket */
  wsFactory?: ProviderWsFactory;
}

/**
 * Browserless provider（PR-3）。这家和其它厂商模型不同：没有创建 / 关闭 / 列表 API，
 * 直连 `wss://<主机>/chromium?token=<key>&timeout=<毫秒>` 就算创建了会话。
 *
 * 【为什么 config.ts 现在在配置层拒绝 kind=browserless（2026-12 实测）】
 * 这家每条 WebSocket 连接都会新开一个浏览器（连接即创建，没有独立的会话概念）：
 * 经网关接入时，网关自己那条连接是一个浏览器（后台截图、实时画面、保活都在它
 * 上面），经代理接入的每个客户端连的是另外的浏览器——客户端操作的和后台 /
 * viewer 看到的不是同一个；免费档 2 个并发连接下，第二个客户端直接被拒
 * （HTTP 429）。我们的远程会话模型要求「一个厂商会话 = 一个可被多方同时
 * 接入的浏览器」，这家结构上不符合，所以配置层解析即拒绝。等机器端支持
 * 单连接多路复用（多条 CDP 连接复用到网关的一条上游连接）后再接回：
 * 类的行为和握手预检都是对的，届时可原样复用。
 *
 * - createSession 先做一次 ws 握手预检（见下），再返回拼好的地址；
 * - closeSession 是空操作（断开连接即结束），只做本地记账；
 * - token 在地址查询参数里，所以这个地址绝不能出现在任何日志 / 错误里。
 *
 * 为什么要有握手预检：这家没有 REST，坏 token、超限的 timeout（免费档单会话
 * 上限 120 秒，超了握手阶段直接拒 HTTP 400）、并发已满都要等到 remote-launch 里
 * puppeteer.connect 才暴露——那时错误不归 provider 管，不触发失败冷却，还会被
 * 管理端算成「机器启动失败」进熔断。预检让我们在 createSession 就把这些变成
 * 带状态码的失败，进冷却、不进熔断。
 *
 * 预检本身是每次创建多一次短连接（连上或被拒即断，几百毫秒）。厂商对不足一个
 * 计费周期（1 unit = 30 秒）的连接如何向上取整未实测，按最坏情况算每次创建
 * 多花 1 个 unit（短会话成本直接翻倍）。
 */
export class BrowserlessRemoteBrowserProvider extends BaseRemoteBrowserProvider {
  readonly kind = 'browserless' as const;

  private readonly apiKey: string;
  private readonly host: string;
  private readonly maxSessionSeconds: number;
  private readonly httpTimeoutMs?: number;
  private readonly wsFactory: ProviderWsFactory;

  constructor(options: BrowserlessProviderOptions) {
    super(options);
    this.apiKey = options.apiKey;
    this.host = normalizeBrowserlessHost(options.host ?? BROWSERLESS_DEFAULT_HOST);
    this.maxSessionSeconds = options.maxSessionSeconds ?? BROWSERLESS_DEFAULT_MAX_SESSION_SECONDS;
    this.httpTimeoutMs = options.httpTimeoutMs;
    this.wsFactory = options.wsFactory ?? ((url: string) => new WebSocket(url) as unknown as ProviderWsSocket);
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

  /**
   * 握手预检：按与 remote-launch 完全相同的地址发起一次 ws 握手，
   * open 了就立刻 close（预检连接不留着），失败按状态码抛脱敏错误。
   */
  private precheckHandshake(): Promise<void> {
    // 地址含 token：这个 Promise 的任何 rejection 都不允许把它带出去
    const url = this.buildEndpoint();
    const timeoutMs = this.httpTimeoutMs ?? PROVIDER_HTTP_TIMEOUT_MS;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const socket = this.wsFactory(url);
      const settle = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => {
        settle(new Error(`[remote-browser:${this.name}] 创建云浏览器会话失败（超时 ${timeoutMs}ms）`));
        socket.terminate();
      }, timeoutMs);
      // 不让这个定时器拖住进程退出
      timer.unref?.();

      socket.on('open', () => {
        settle();
        // 预检连上即断：不留着这条连接，真正的连接由 remote-launch 的 puppeteer.connect 建立
        socket.close();
      });
      socket.on('unexpected-response', (_request, response) => {
        const status = response.statusCode ?? 0;
        // 提示只写实测证实过的原因（2026-12 免费档实测）：400 = timeout 超过套餐
        // 单会话上限；坏 token 和不带 token 都是 401；并发占满是 429，不设想当然的提示
        let hint = '';
        if (status === 400) {
          hint = '（timeout 超过套餐上限）';
        } else if (status === 401 || status === 403) {
          hint = '（token 无效或权限不足）';
        }
        // 429（并发占满）可能带 Retry-After：透传给冷却模块，按它冷却（上限 1 小时）
        const retryAfter = response.headers?.['retry-after'];
        const retryAfterRaw = Array.isArray(retryAfter) ? retryAfter.join(', ') : retryAfter;
        settle(
          new RemoteProviderHttpError(
            `[remote-browser:${this.name}] 创建云浏览器会话失败: 握手被拒 HTTP ${status}${hint}`,
            { status, retryAfterRaw }
          )
        );
        socket.terminate();
      });
      socket.on('error', (error: Error) => {
        // ws 的 error 消息偶尔会带请求地址（含 token）：复用 HTTP 层的脱敏
        settle(
          new Error(
            `[remote-browser:${this.name}] 创建云浏览器会话失败（网络错误）: ${sanitizeNetworkErrorMessage(
              error?.message ?? String(error)
            )}`
          )
        );
        socket.terminate();
      });
    });
  }

  async createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession> {
    try {
      // 先预检：握手过了才算创建成功，才登记活跃计数
      await this.precheckHandshake();
      const providerSessionId = randomUUID();
      this.trackSessionCreated(providerSessionId);
      this.cooldown.noteSuccess();
      logSessionCreated(this.name, options.sessionId, providerSessionId);
      return { wsEndpoint: this.buildEndpoint(), providerSessionId };
    } catch (error: unknown) {
      this.cooldown.noteFailure(error);
      throw error;
    }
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
