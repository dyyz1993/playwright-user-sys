/**
 * 远程浏览器 provider 抽象（PR-1：机器端经 CDP 连第三方云浏览器）。
 *
 * provider 负责「创建 / 关闭远程浏览器会话」这一层，拿到 wsEndpoint 之后由
 * remote-launch 用 puppeteer.connect 接上。是否允许再开一个会话由 canAccept 决定：
 * 并发满、当日预算用完、凭据缺失都要能拒绝，选择逻辑见 selector.ts。
 */

export interface RemoteProviderCreateOptions {
  /** 机器端会话 id（static-ws 没有远端会话 id，用它占位做活跃计数） */
  sessionId: string;
  viewport?: { width: number; height: number };
  userAgent?: string;
  headless?: boolean;
}

export interface RemoteProviderSession {
  /** provider 返回的 CDP WebSocket 地址（本机 mock 为 ws://，cloudflare 为 wss://） */
  wsEndpoint: string;
  /**
   * provider 侧的会话 id，关闭 / 计费对账时用。
   * cloudflare 是它返回的 sessionId；static-ws 没有远端会话概念，复用机器端会话 id。
   */
  providerSessionId?: string;
}

export interface RemoteCapacityCheck {
  ok: boolean;
  /** 拒绝原因（并发已满 / 预算用完 / 凭据缺失），选择器汇总后抛 NoRemoteCapacityError 用 */
  reason?: string;
}

export interface RemoteBrowserProvider {
  /** 配置里的 provider 名（日志、SessionInfo.remote.provider 引用） */
  readonly name: string;
  readonly kind: 'cloudflare' | 'static-ws' | 'kernel' | 'browserbase' | 'hyperbrowser' | 'browserless';
  /** 配置的并发上限 */
  readonly maxConcurrent: number;
  /** 当前活跃会话数（本机进程内计数，不做远端对账——那是后续项） */
  activeCount(): number;
  /** 现在还能不能再接一个会话 */
  canAccept(): RemoteCapacityCheck;
  /**
   * 在 provider 上创建一个远程浏览器会话，返回可连接的 CDP WebSocket 地址。
   * 网络错误 / 非 2xx / 响应缺字段都抛带 provider 名的错误。
   */
  createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession>;
  /**
   * 关闭 provider 侧的远程会话。必须幂等、可重复调用：启动超时兜底、正常关闭、
   * 断线兜底都会走到。第三方按运行时长计费，关不掉 = 孤儿会话一直在烧钱。
   */
  closeSession(providerSessionId: string): Promise<void>;
  /**
   * 列出 provider 侧的远程会话（对账 / 调试用；cloudflare 有，static-ws 没有）。
   */
  listSessions?(): Promise<unknown>;
  /**
   * 连接 / 代理透传时要带的 HTTP 头（如 cloudflare 的 Authorization: Bearer）。
   * 没有的 provider 返回 undefined。
   */
  connectionHeaders?(): Record<string, string> | undefined;
}
