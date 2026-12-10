import type {
  RemoteBrowserProvider,
  RemoteCapacityCheck,
  RemoteProviderCreateOptions,
  RemoteProviderSession,
} from '../provider.js';

export interface StaticWsProviderOptions {
  name: string;
  /** 固定的 CDP WebSocket 地址（来自配置里 wsEndpointEnv 指向的环境变量） */
  wsEndpoint: string;
  maxConcurrent: number;
}

/**
 * 固定 ws 地址的远程浏览器 provider：测试 / 调试用。
 * 没有远端会话 id 概念，createSession 用机器端会话 id 占位（providerSessionId = sessionId），
 * 关闭时只做本地计数，不发任何远端请求。
 */
export class StaticWsRemoteBrowserProvider implements RemoteBrowserProvider {
  readonly name: string;
  readonly kind = 'static-ws' as const;
  readonly maxConcurrent: number;

  private readonly wsEndpoint: string;
  /** 占位会话 id 集合（即机器端会话 id） */
  private readonly active = new Set<string>();

  constructor(options: StaticWsProviderOptions) {
    this.name = options.name;
    this.wsEndpoint = options.wsEndpoint;
    this.maxConcurrent = options.maxConcurrent;
  }

  activeCount(): number {
    return this.active.size;
  }

  canAccept(): RemoteCapacityCheck {
    if (this.active.size >= this.maxConcurrent) {
      return { ok: false, reason: `并发已满 (${this.active.size}/${this.maxConcurrent})` };
    }
    return { ok: true };
  }

  async createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession> {
    this.active.add(options.sessionId);
    return { wsEndpoint: this.wsEndpoint, providerSessionId: options.sessionId };
  }

  async closeSession(providerSessionId: string): Promise<void> {
    this.active.delete(providerSessionId);
  }
}
