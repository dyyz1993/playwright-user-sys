/**
 * Browserless 远程浏览器 provider（PR-3）单元测试。
 * 这家没有创建 / 关闭 / 列表 API，全靠拼 ws 直连地址，createSession 里做一次握手预检：
 * - 地址拼接（默认主机 / 配置主机 / 协议前缀剥离 / token 与 timeout 查询参数）
 * - 预检 open → 返回地址并立刻 close；providerSessionId 是 uuid
 * - 预检握手 400 / 401 → 抛带状态码的脱敏错误（无 token 无地址）并进冷却（401 更长）
 * - 预检超时 → 超时错误 + 冷却，socket 被硬断
 * - 关闭是空操作（不发任何请求），只做本地记账
 * - 并发上限与当日预算
 * 全部 mock（wsFactory 注入），不碰真网络。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BrowserlessRemoteBrowserProvider,
  BROWSERLESS_DEFAULT_HOST,
  BROWSERLESS_DEFAULT_MAX_SESSION_SECONDS,
  normalizeBrowserlessHost,
} from '../../../../../machine/remote-browser/providers/browserless.js';
import { RemoteProviderHttpError } from '../../../../../machine/remote-browser/providers/provider-http.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

const FAKE_KEY = 'fake-browserless-token';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 假的预检 socket：记录事件监听与 close/terminate 调用，测试里按需 emit */
interface FakeWsSocket {
  url: string;
  closeCalls: number;
  terminateCalls: number;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  close(): void;
  terminate(): void;
  emit(event: string, ...args: unknown[]): void;
}

type WsBehavior = 'open' | { status: number; headers?: Record<string, string> } | 'hang';

/** 造一个可注入的 wsFactory：open 立即连上；{status} 回握手拒绝；hang 永不响应 */
function makeWsFactory(behavior: WsBehavior): { factory: ReturnType<typeof vi.fn>; sockets: FakeWsSocket[] } {
  const sockets: FakeWsSocket[] = [];
  const factory = vi.fn((url: string) => {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    const socket: FakeWsSocket = {
      url,
      closeCalls: 0,
      terminateCalls: 0,
      on(event, listener) {
        const list = listeners.get(event) ?? [];
        list.push(listener);
        listeners.set(event, list);
        return socket;
      },
      close() {
        socket.closeCalls++;
      },
      terminate() {
        socket.terminateCalls++;
      },
      emit(event, ...args) {
        for (const listener of listeners.get(event) ?? []) listener(...args);
      },
    };
    sockets.push(socket);
    if (behavior === 'open') {
      queueMicrotask(() => socket.emit('open'));
    } else if (typeof behavior === 'object') {
      queueMicrotask(() =>
        socket.emit('unexpected-response', {}, { statusCode: behavior.status, headers: behavior.headers })
      );
    }
    return socket;
  });
  return { factory, sockets };
}

function makeProvider(
  overrides: Partial<ConstructorParameters<typeof BrowserlessRemoteBrowserProvider>[0]> = {},
  wsBehavior: WsBehavior = 'open'
) {
  const ws = makeWsFactory(wsBehavior);
  const provider = new BrowserlessRemoteBrowserProvider({
    name: 'bl-main',
    apiKey: FAKE_KEY,
    maxConcurrent: 2,
    wsFactory: ws.factory as unknown as ConstructorParameters<typeof BrowserlessRemoteBrowserProvider>[0]['wsFactory'],
    ...overrides,
  });
  return { provider, ws };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createSession（预检 open + 拼地址）', () => {
  it('预检 open 后返回地址；不填 maxSessionSeconds 默认 120（免费档上限）', async () => {
    const { provider, ws } = makeProvider();
    const session = await provider.createSession({ sessionId: 's1' });
    expect(session.wsEndpoint).toBe(`wss://${BROWSERLESS_DEFAULT_HOST}/chromium?token=${FAKE_KEY}&timeout=120000`);
    expect(session.providerSessionId).toMatch(UUID_RE);
    expect(provider.activeCount()).toBe(1);
    // 预检连上即断：不留着这条连接
    expect(ws.sockets).toHaveLength(1);
    expect(ws.sockets[0].closeCalls).toBe(1);
  });

  it('显式 maxSessionSeconds 被尊重（不被夹到 120）：600 → timeout=600000', async () => {
    const { provider } = makeProvider({ maxSessionSeconds: 600 });
    const session = await provider.createSession({ sessionId: 's1' });
    expect(session.wsEndpoint).toContain('&timeout=600000');
  });

  it('timeout 查询参数来自 maxSessionSeconds × 1000（毫秒）', async () => {
    const { provider } = makeProvider({ maxSessionSeconds: 90 });
    const session = await provider.createSession({ sessionId: 's1' });
    expect(session.wsEndpoint).toContain('&timeout=90000');
  });

  it('默认常量就是 120（BROWSERLESS_DEFAULT_MAX_SESSION_SECONDS）', () => {
    expect(BROWSERLESS_DEFAULT_MAX_SESSION_SECONDS).toBe(120);
  });

  it('host 可覆盖（含协议前缀 / 尾斜杠时剥掉）', async () => {
    const { provider } = makeProvider({ host: 'https://sfo.browserless.io/' });
    const session = await provider.createSession({ sessionId: 's1' });
    expect(session.wsEndpoint).toBe(`wss://sfo.browserless.io/chromium?token=${FAKE_KEY}&timeout=120000`);
  });

  it('含 token 的 ws 地址绝不进日志，预检用的地址也不留痕', async () => {
    const { provider } = makeProvider();
    await provider.createSession({ sessionId: 's1' });
    const logText = JSON.stringify([
      mockLogger.info.mock.calls,
      mockLogger.warn.mock.calls,
      mockLogger.error.mock.calls,
    ]);
    expect(logText).not.toContain(FAKE_KEY);
    expect(logText).not.toContain('wss://');
    expect(logText).not.toContain('chromium');
  });
});

describe('预检握手失败（脱敏 + 冷却）', () => {
  it('握手 400（超限的 timeout）：抛带状态码的脱敏错误，无 token 无地址，进冷却', async () => {
    let nowMs = 1_700_000_000_000;
    const { provider, ws } = makeProvider({ maxSessionSeconds: 600, now: () => nowMs }, { status: 400 });

    let thrown: unknown;
    try {
      await provider.createSession({ sessionId: 's1' });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).toContain('握手被拒 HTTP 400');
    // 实测：400 只对应 timeout 超过套餐上限；并发占满的是 429，不设想当然
    expect(String(thrown)).toContain('timeout 超过套餐上限');
    expect(String(thrown)).not.toContain('并发已满');
    expect(String(thrown)).not.toContain(FAKE_KEY);
    expect(String(thrown)).not.toContain('wss://');
    expect(provider.activeCount()).toBe(0);
    // 失败的 socket 被硬断；预检地址只进过工厂函数（不在错误 / 日志里）
    expect(ws.sockets[0].terminateCalls).toBe(1);
    expect(ws.sockets[0].url).toContain(FAKE_KEY);

    // 冷却生效（400 不是鉴权错误，走默认 60 秒）
    const rejected = provider.canAccept();
    expect(rejected.ok).toBe(false);
    expect(rejected.reason).toContain('HTTP 400');
    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('握手 401（token 问题）：错误无 token 无地址，冷却 10 分钟（比默认长）', async () => {
    let nowMs = 1_700_000_000_000;
    const { provider } = makeProvider({ now: () => nowMs }, { status: 401 });

    let thrown: unknown;
    try {
      await provider.createSession({ sessionId: 's1' });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).toContain('握手被拒 HTTP 401');
    expect(String(thrown)).not.toContain(FAKE_KEY);
    expect(String(thrown)).not.toContain('wss://');

    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(false);
    const rejected = provider.canAccept();
    expect(rejected.reason).toContain('鉴权失败 HTTP 401');
    nowMs += 600_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('握手 429（并发占满）：抛带 status 429 的 RemoteProviderHttpError，无 token 无地址', async () => {
    const { provider } = makeProvider({}, { status: 429 });

    let thrown: unknown;
    try {
      await provider.createSession({ sessionId: 's1' });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RemoteProviderHttpError);
    expect((thrown as RemoteProviderHttpError).status).toBe(429);
    expect(String(thrown)).toContain('握手被拒 HTTP 429');
    expect(String(thrown)).not.toContain(FAKE_KEY);
    expect(String(thrown)).not.toContain('wss://');
    expect(provider.canAccept().ok).toBe(false);
    expect(provider.canAccept().reason).toContain('HTTP 429');
  });

  it('握手 429 带 Retry-After：冷却时长按它走', async () => {
    let nowMs = 1_700_000_000_000;
    const { provider } = makeProvider({ now: () => nowMs }, { status: 429, headers: { 'retry-after': '300' } });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/429/);
    // Retry-After=300：60 秒时仍在冷却，299 秒时仍在，300 秒整点到期
    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(false);
    nowMs += 239_000;
    expect(provider.canAccept().ok).toBe(false);
    nowMs += 1_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('握手 429 不带 Retry-After：按默认 60 秒冷却', async () => {
    let nowMs = 1_700_000_000_000;
    const { provider } = makeProvider({ now: () => nowMs }, { status: 429 });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/429/);
    nowMs += 59_000;
    expect(provider.canAccept().ok).toBe(false);
    nowMs += 1_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('预检超时：抛超时错误、socket 被硬断、进冷却，到期恢复', async () => {
    let nowMs = 1_700_000_000_000;
    const { provider, ws } = makeProvider({ now: () => nowMs, httpTimeoutMs: 20 }, 'hang');

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/超时 20ms/);
    expect(ws.sockets[0].terminateCalls).toBe(1);
    expect(provider.activeCount()).toBe(0);
    expect(provider.canAccept().ok).toBe(false);

    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('预检网络错误：脱敏后抛（地址里的 token 不出现）', async () => {
    const factory = vi.fn((url: string) => {
      const socket = {
        on: vi.fn(),
        close: vi.fn(),
        terminate: vi.fn(),
      };
      queueMicrotask(() => {
        const onCalls = (socket.on as ReturnType<typeof vi.fn>).mock.calls as Array<[string, (e: Error) => void]>;
        for (const [event, listener] of onCalls) {
          if (event === 'error') listener(new Error(`connect ECONNRESET ${url}`));
        }
      });
      return socket;
    });
    const provider = new BrowserlessRemoteBrowserProvider({
      name: 'bl-main',
      apiKey: FAKE_KEY,
      maxConcurrent: 2,
      wsFactory: factory as unknown as ConstructorParameters<typeof BrowserlessRemoteBrowserProvider>[0]['wsFactory'],
    });
    let thrown: unknown;
    try {
      await provider.createSession({ sessionId: 's1' });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).toContain('（网络错误）');
    expect(String(thrown)).not.toContain(FAKE_KEY);
    expect(String(thrown)).not.toContain('wss://');
    expect(provider.canAccept().ok).toBe(false);
  });
});

describe('closeSession（空操作）', () => {
  it('不发任何网络请求，活跃计数回落', async () => {
    const { provider } = makeProvider();
    const session = await provider.createSession({ sessionId: 's1' });
    const providerSessionId = session.providerSessionId as string;
    expect(provider.activeCount()).toBe(1);
    await expect(provider.closeSession(providerSessionId)).resolves.toBeUndefined();
    expect(provider.activeCount()).toBe(0);
  });

  it('重复关闭也安全（幂等）', async () => {
    const { provider } = makeProvider();
    const session = await provider.createSession({ sessionId: 's1' });
    const providerSessionId = session.providerSessionId as string;
    await provider.closeSession(providerSessionId);
    await expect(provider.closeSession(providerSessionId)).resolves.toBeUndefined();
  });
});

describe('并发与预算', () => {
  it('并发满：canAccept 拒绝并给出原因', async () => {
    const provider = makeProvider({ maxConcurrent: 1 }).provider;
    expect(provider.canAccept()).toEqual({ ok: true });
    await provider.createSession({ sessionId: 's1' });
    const check = provider.canAccept();
    expect(check.ok).toBe(false);
    expect(check.reason).toContain('并发已满');
    expect(check.reason).toContain('(1/1)');
  });

  it('当日预算：关闭时累计运行分钟数，用完拒绝；UTC 日切后重新可用', async () => {
    let nowMs = 1_700_000_000_000;
    const { provider } = makeProvider({ dailyBudgetMinutes: 9, now: () => nowMs });
    const session = await provider.createSession({ sessionId: 's1' });
    nowMs += 10 * 60_000; // 跑 10 分钟 > 9 分钟预算
    await provider.closeSession(session.providerSessionId as string);

    const refused = provider.canAccept();
    expect(refused.ok).toBe(false);
    expect(refused.reason).toContain('当日预算');

    nowMs += 24 * 60 * 60 * 1000;
    expect(provider.canAccept().ok).toBe(true);
  });
});

describe('normalizeBrowserlessHost', () => {
  it('剥协议前缀与尾斜杠', () => {
    expect(normalizeBrowserlessHost('production-sfo.browserless.io')).toBe('production-sfo.browserless.io');
    expect(normalizeBrowserlessHost('https://sfo.browserless.io/')).toBe('sfo.browserless.io');
    expect(normalizeBrowserlessHost('wss://london.browserless.io')).toBe('london.browserless.io');
  });
});
