/**
 * Cloudflare 远程浏览器 provider（PR-1）单元测试。
 * HTTP 全部 mock（fetchImpl 注入），不碰网：
 * - 创建：POST 端点、Authorization 头、keep_alive 查询参数；成功返回 ws + sessionId
 * - 非 2xx / 网络错误 / 响应缺字段 → 抛带 provider 名的错误
 * - 关闭：DELETE 路径；404 当成功；非 2xx 抛错
 * - 并发上限与当日预算（注入时钟累计运行分钟数）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CloudflareRemoteBrowserProvider } from '../../../../machine/remote-browser/providers/cloudflare.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function makeFetch(
  responder: (call: FetchCall) => { status: number; body?: unknown; headers?: Record<string, string> } | Promise<never>
): {
  fetchMock: ReturnType<typeof vi.fn>;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call: FetchCall = { url: String(url), init };
    calls.push(call);
    const result = await responder(call);
    const headerEntries = Object.entries(result.headers ?? {});
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      headers: {
        get: (name: string) => headerEntries.find(([key]) => key.toLowerCase() === name)?.[1] ?? null,
      },
      json: async () => result.body,
    } as Response;
  });
  return { fetchMock, calls };
}

const BASE = 'https://api.cloudflare.com/client/v4/accounts/acct-1/browser-rendering/devtools';

function makeProvider(
  fetchMock: ReturnType<typeof vi.fn>,
  overrides: Partial<ConstructorParameters<typeof CloudflareRemoteBrowserProvider>[0]> = {}
): CloudflareRemoteBrowserProvider {
  return new CloudflareRemoteBrowserProvider({
    name: 'cf-main',
    accountId: 'acct-1',
    apiToken: 'SECRET-TOKEN',
    maxConcurrent: 2,
    keepAliveMs: 1_200_000,
    fetchImpl: fetchMock as unknown as typeof fetch,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createSession', () => {
  it('成功：POST 到正确端点、带 Bearer 头和 keep_alive 参数，返回 ws 与 sessionId', async () => {
    const { fetchMock, calls } = makeFetch(() => ({
      status: 200,
      body: { sessionId: 'cf-session-1', webSocketDebuggerUrl: 'wss://browser.dev/cf-session-1' },
    }));
    const provider = makeProvider(fetchMock);

    const session = await provider.createSession({ sessionId: 'machine-s1' });

    expect(session.wsEndpoint).toBe('wss://browser.dev/cf-session-1');
    expect(session.providerSessionId).toBe('cf-session-1');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/browser?keep_alive=1200000`);
    expect(calls[0].init?.method).toBe('POST');
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer SECRET-TOKEN');
    expect(provider.activeCount()).toBe(1);
    // 日志只打 id，不打 token
    const logText = JSON.stringify([
      mockLogger.info.mock.calls,
      mockLogger.warn.mock.calls,
      mockLogger.error.mock.calls,
    ]);
    expect(logText).not.toContain('SECRET-TOKEN');
  });

  it('非 2xx：抛带 provider 名的错误（不把响应 body 打进日志）', async () => {
    const { fetchMock } = makeFetch(() => ({ status: 403 }));
    const provider = makeProvider(fetchMock);
    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/\[remote-browser:cf-main\].*403/);
  });

  it('网络错误：抛带 provider 名的错误', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const provider = makeProvider(fetchMock);
    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/\[remote-browser:cf-main\].*ECONNRESET/);
  });

  it('响应缺 webSocketDebuggerUrl：抛错，不登记活跃会话', async () => {
    const { fetchMock } = makeFetch(() => ({ status: 200, body: { sessionId: 'cf-1' } }));
    const provider = makeProvider(fetchMock);
    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/webSocketDebuggerUrl/);
    expect(provider.activeCount()).toBe(0);
  });

  it('并发满：canAccept 拒绝并给出原因', async () => {
    // 每次创建返回不同的远端 sessionId：mock 固定值会让 Set 去重、活跃计数上不去
    let created = 0;
    const { fetchMock } = makeFetch(() => ({
      status: 200,
      body: { sessionId: `cf-${++created}`, webSocketDebuggerUrl: 'wss://browser.dev/x' },
    }));
    const provider = makeProvider(fetchMock, { maxConcurrent: 2 });
    expect(provider.canAccept()).toEqual({ ok: true });
    await provider.createSession({ sessionId: 's1' });
    await provider.createSession({ sessionId: 's2' });
    const check = provider.canAccept();
    expect(check.ok).toBe(false);
    expect(check.reason).toContain('并发已满');
    expect(check.reason).toContain('(2/2)');
  });

  it('keepAliveMs 未配置：创建请求不带 keep_alive 查询参数', async () => {
    const { fetchMock, calls } = makeFetch(() => ({
      status: 200,
      body: { sessionId: 'cf-1', webSocketDebuggerUrl: 'wss://x' },
    }));
    const provider = makeProvider(fetchMock, { keepAliveMs: undefined });
    await provider.createSession({ sessionId: 's1' });
    expect(calls[0].url).toBe(`${BASE}/browser`);
  });
});

describe('closeSession', () => {
  it('DELETE 到正确端点，活跃计数回落', async () => {
    const { fetchMock, calls } = makeFetch(() => ({
      status: 200,
      body: { sessionId: 'cf-1', webSocketDebuggerUrl: 'wss://x' },
    }));
    const provider = makeProvider(fetchMock);
    await provider.createSession({ sessionId: 's1' });
    expect(provider.activeCount()).toBe(1);

    // 关闭的必须是 createSession 实际登记的那个 providerSessionId
    await provider.closeSession('cf-1');

    const deletes = calls.filter((call) => call.init?.method === 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(deletes[0].url).toBe(`${BASE}/browser/cf-1`);
    expect(deletes[0].init?.headers).toMatchObject({ Authorization: 'Bearer SECRET-TOKEN' });
    expect(provider.activeCount()).toBe(0);
  });

  it('404（远端已经没了）当成功，不抛错', async () => {
    const { fetchMock } = makeFetch(() => ({ status: 404, body: {} }));
    const provider = makeProvider(fetchMock);
    await expect(provider.closeSession('gone')).resolves.toBeUndefined();
  });

  it('非 2xx（非 404）：抛带 provider 名的错误', async () => {
    const { fetchMock } = makeFetch(() => ({ status: 500, body: {} }));
    const provider = makeProvider(fetchMock);
    await expect(provider.closeSession('cf-1')).rejects.toThrow(/\[remote-browser:cf-main\].*500/);
  });

  it('网络错误：抛错（调用方兜日志，不让失败挡住其余清理）', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('socket hang up');
    });
    const provider = makeProvider(fetchMock);
    await expect(provider.closeSession('cf-1')).rejects.toThrow(/\[remote-browser:cf-main\]/);
  });
});

describe('当日预算（dailyBudgetMinutes）', () => {
  it('运行分钟数累计到预算后拒绝新会话；UTC 日切后重新可用', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeFetch(() => ({
      status: 200,
      body: { sessionId: 'cf-x', webSocketDebuggerUrl: 'wss://x' },
    }));
    const provider = makeProvider(fetchMock, { dailyBudgetMinutes: 9, now: () => nowMs });

    expect(provider.canAccept().ok).toBe(true);
    await provider.createSession({ sessionId: 's1' });
    nowMs += 10 * 60_000; // 跑 10 分钟 > 9 分钟预算
    await provider.closeSession('cf-x');

    const refused = provider.canAccept();
    expect(refused.ok).toBe(false);
    expect(refused.reason).toContain('当日预算');

    // 次日（UTC 日切）：用量清零，重新可用
    nowMs += 24 * 60 * 60 * 1000;
    await provider.createSession({ sessionId: 's2' });
    expect(provider.canAccept().ok).toBe(true);
  });

  it('预算充足时 canAccept 一直通过', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeFetch(() => ({
      status: 200,
      body: { sessionId: 'cf-x', webSocketDebuggerUrl: 'wss://x' },
    }));
    const provider = makeProvider(fetchMock, { dailyBudgetMinutes: 60, now: () => nowMs });
    await provider.createSession({ sessionId: 's1' });
    nowMs += 5 * 60_000;
    await provider.closeSession('cf-x');
    expect(provider.canAccept().ok).toBe(true);
  });

  it('listSessions 走 GET /session 端点', async () => {
    const { fetchMock, calls } = makeFetch(() => ({ status: 200, body: { sessions: [] } }));
    const provider = makeProvider(fetchMock);
    await provider.listSessions();
    expect(calls[0].url).toBe(`${BASE}/session`);
    expect(calls[0].init?.method).toBe('GET');
  });

  it('connectionHeaders 提供 Bearer 头（puppeteer.connect / 代理透传都要用）', () => {
    const { fetchMock } = makeFetch(() => ({ status: 200, body: {} }));
    const provider = makeProvider(fetchMock);
    expect(provider.connectionHeaders()).toEqual({ Authorization: 'Bearer SECRET-TOKEN' });
  });
});

describe('失败后冷却（PR-3）', () => {
  it('创建 429 后 canAccept 拒绝（reason 无密钥），默认 60 秒后恢复', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeFetch(() => ({
      status: 429,
      body: { errors: [{ message: 'Browser time limit exceeded for today SECRET-TOKEN' }] },
    }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    let thrown: unknown;
    try {
      await provider.createSession({ sessionId: 's1' });
    } catch (error: unknown) {
      thrown = error;
    }
    // 错误里只有状态码，响应正文（含 token）不出现
    expect(String(thrown)).toContain('HTTP 429');
    expect(String(thrown)).not.toContain('SECRET-TOKEN');
    expect(String(thrown)).not.toContain('time limit');

    const rejected = provider.canAccept();
    expect(rejected.ok).toBe(false);
    expect(rejected.reason).toContain('冷却中');
    expect(rejected.reason).not.toContain('SECRET-TOKEN');

    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('429 带 Retry-After：按它冷却（上限 1 小时）', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeFetch(() => ({
      status: 429,
      body: {},
      headers: { 'retry-after': '300' },
    }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/429/);
    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(false);
    nowMs += 241_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('创建 401（鉴权失效）：冷却 10 分钟', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeFetch(() => ({ status: 401, body: {} }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/401/);
    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(false);
    nowMs += 600_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('只有创建失败才进冷却：关闭失败不影响 canAccept', async () => {
    const nowMs = 1_700_000_000_000;
    const closeShouldFail = true;
    const { fetchMock } = makeFetch((call) => {
      if (call.init?.method === 'DELETE' && closeShouldFail) {
        return { status: 500, body: {} };
      }
      return { status: 200, body: { sessionId: 'cf-x', webSocketDebuggerUrl: 'wss://x' } };
    });
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    await provider.createSession({ sessionId: 's1' });
    await expect(provider.closeSession('cf-x')).rejects.toThrow(/500/);
    // 关闭失败不冷却（也不该把并发算成已满）
    expect(provider.canAccept().ok).toBe(true);
    expect(provider.activeCount()).toBe(0);
  });
});
