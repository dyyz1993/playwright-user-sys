/**
 * Kernel 远程浏览器 provider（PR-3）单元测试。
 * HTTP 全部 mock（fetchImpl 注入），不碰网：
 * - 创建：POST /browsers、Bearer 头、body 的 timeout_seconds（keepAliveMs 换算 + 夹取）与 headless
 * - 关闭：DELETE /browsers/{id}；404 当成功；非 2xx 抛错
 * - 错误脱敏：429 / 401 / 网络错误（含带 token 的地址）/ 超时 → 状态码进错误、token 和响应正文不进
 * - 冷却：失败后 canAccept 拒绝、Retry-After 遵守、到期恢复、鉴权错误更长
 * - 当日预算与 UTC 日切
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { KernelRemoteBrowserProvider } from '../../../../../machine/remote-browser/providers/kernel.js';
import { makeProviderFetch } from './fetch-mock.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

const FAKE_KEY = 'fake-kernel-key';
const WS_URL = 'wss://proxy.abc123.onkernel.com:8443/browser/cdp?jwt=fake-jwt-payload';

function makeProvider(
  fetchMock: ReturnType<typeof vi.fn>,
  overrides: Partial<ConstructorParameters<typeof KernelRemoteBrowserProvider>[0]> = {}
): KernelRemoteBrowserProvider {
  return new KernelRemoteBrowserProvider({
    name: 'kernel-main',
    apiKey: FAKE_KEY,
    maxConcurrent: 2,
    keepAliveMs: 60_000,
    fetchImpl: fetchMock as unknown as typeof fetch,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createSession', () => {
  it('成功：POST 到 /browsers、带 Bearer 头、body 带 timeout_seconds 与 headless，返回 ws 与 session_id', async () => {
    const { fetchMock, calls } = makeProviderFetch(() => ({
      status: 201,
      body: { session_id: 'k-1', cdp_ws_url: WS_URL },
    }));
    const provider = makeProvider(fetchMock);

    const session = await provider.createSession({ sessionId: 'machine-s1' });

    expect(session.wsEndpoint).toBe(WS_URL);
    expect(session.providerSessionId).toBe('k-1');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.onkernel.com/browsers');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers).toMatchObject({ Authorization: `Bearer ${FAKE_KEY}` });
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ timeout_seconds: 60, headless: true });
    expect(provider.activeCount()).toBe(1);
    // ws 地址里带 jwt、请求头里带 key：都不许进日志
    const logText = JSON.stringify([
      mockLogger.info.mock.calls,
      mockLogger.warn.mock.calls,
      mockLogger.error.mock.calls,
    ]);
    expect(logText).not.toContain('fake-jwt-payload');
    expect(logText).not.toContain(FAKE_KEY);
    expect(logText).not.toContain('wss://');
  });

  it('timeout_seconds 由 keepAliveMs 换算并夹到 10–259200：未配置兜底 60', async () => {
    const cases: Array<{ keepAliveMs: number | undefined; expected: number }> = [
      { keepAliveMs: 60_000, expected: 60 },
      { keepAliveMs: undefined, expected: 60 },
      { keepAliveMs: 5_000, expected: 10 }, // 5 秒 < 下限 10
      { keepAliveMs: 400_000_000, expected: 259_200 }, // 上限 72 小时
    ];
    for (const item of cases) {
      const { fetchMock, calls } = makeProviderFetch(() => ({
        status: 201,
        body: { session_id: 'k-x', cdp_ws_url: 'wss://x' },
      }));
      const provider = makeProvider(fetchMock, { keepAliveMs: item.keepAliveMs });
      await provider.createSession({ sessionId: 's' });
      expect(JSON.parse(String(calls[0].init?.body)).timeout_seconds).toBe(item.expected);
    }
  });

  it('响应缺 cdp_ws_url：抛错，不登记活跃会话', async () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 200, body: { session_id: 'k-1' } }));
    const provider = makeProvider(fetchMock);
    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/cdp_ws_url/);
    expect(provider.activeCount()).toBe(0);
  });

  it('超时：mock 挂起时按注入的超时抛「超时」错误', async () => {
    const fetchMock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });
    const provider = makeProvider(fetchMock, { httpTimeoutMs: 20 });
    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/超时 20ms/);
    expect(provider.activeCount()).toBe(0);
  }, 10_000);

  it('网络错误：地址里的 token 被剥掉再抛', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('getaddrinfo ENOTFOUND wss://proxy.onkernel.com/browser/cdp?jwt=fake-jwt-payload');
    });
    const provider = makeProvider(fetchMock);
    let thrown: unknown;
    try {
      await provider.createSession({ sessionId: 's1' });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).toContain('[remote-browser:kernel-main]');
    expect(String(thrown)).not.toContain('fake-jwt-payload');
    expect(String(thrown)).not.toContain('wss://');
  });
});

describe('closeSession', () => {
  it('DELETE 到 /browsers/{id}，活跃计数回落', async () => {
    const { fetchMock, calls } = makeProviderFetch((call) =>
      call.init?.method === 'DELETE'
        ? { status: 204, body: undefined }
        : { status: 201, body: { session_id: 'k-1', cdp_ws_url: 'wss://x' } }
    );
    const provider = makeProvider(fetchMock);
    await provider.createSession({ sessionId: 's1' });
    expect(provider.activeCount()).toBe(1);

    await provider.closeSession('k-1');

    const deletes = calls.filter((call) => call.init?.method === 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(deletes[0].url).toBe('https://api.onkernel.com/browsers/k-1');
    expect(provider.activeCount()).toBe(0);
  });

  it('404（远端已经没了）当成功，不抛错', async () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 404, body: {} }));
    const provider = makeProvider(fetchMock);
    await expect(provider.closeSession('gone')).resolves.toBeUndefined();
  });

  it('非 2xx（非 404）：抛带 provider 名和状态码的错误', async () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 500, body: {} }));
    const provider = makeProvider(fetchMock);
    await expect(provider.closeSession('k-1')).rejects.toThrow(/\[remote-browser:kernel-main\].*500/);
  });
});

describe('listSessions / connectionHeaders', () => {
  it('listSessions 走 GET /browsers', async () => {
    const { fetchMock, calls } = makeProviderFetch(() => ({ status: 200, body: [] }));
    const provider = makeProvider(fetchMock);
    await provider.listSessions();
    expect(calls[0].url).toBe('https://api.onkernel.com/browsers');
    expect(calls[0].init?.method).toBe('GET');
  });

  it('连接鉴权靠 cdp_ws_url 自带的 jwt：不实现 connectionHeaders', () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 200, body: {} }));
    const provider = makeProvider(fetchMock);
    expect(provider.connectionHeaders).toBeUndefined();
  });
});

describe('失败后冷却（canAccept）', () => {
  it('创建 429 后冷却，canAccept 拒绝；默认 60 秒后恢复；错误里没有响应正文', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeProviderFetch(() => ({
      status: 429,
      body: { message: 'quota gone fake-kernel-key' },
    }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/HTTP 429/);
    // 响应正文（含假 token）不进错误信息
    let thrown: unknown;
    try {
      await provider.createSession({ sessionId: 's1' });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).not.toContain('fake-kernel-key');
    expect(String(thrown)).not.toContain('quota gone');

    const rejected = provider.canAccept();
    expect(rejected.ok).toBe(false);
    expect(rejected.reason).toContain('冷却中');
    // 冷却期间 provider 也不该被日志打出 key
    expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain(FAKE_KEY);

    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('Retry-After 被遵守：retry-after=120 冷却 120 秒', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeProviderFetch(() => ({
      status: 429,
      body: {},
      headers: { 'retry-after': '120' },
    }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/429/);
    nowMs += 61_000;
    expect(provider.canAccept().ok).toBe(false);
    nowMs += 58_000;
    expect(provider.canAccept().ok).toBe(false);
    nowMs += 1_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('401 鉴权错误冷却 10 分钟（比默认 60 秒长）', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeProviderFetch(() => ({ status: 401, body: {} }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/401/);
    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(false);
    const rejected = provider.canAccept();
    expect(rejected.reason).toContain('鉴权失败 HTTP 401');
    nowMs += 600_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('成功一次清零：失败后下一次创建成功即可再接会话', async () => {
    const nowMs = 1_700_000_000_000;
    let shouldFail = true;
    const { fetchMock } = makeProviderFetch(() =>
      shouldFail ? { status: 500, body: {} } : { status: 201, body: { session_id: 'k-ok', cdp_ws_url: 'wss://x' } }
    );
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/500/);
    expect(provider.canAccept().ok).toBe(false);

    shouldFail = false;
    const session = await provider.createSession({ sessionId: 's2' });
    expect(session.providerSessionId).toBe('k-ok');
    expect(provider.canAccept().ok).toBe(true);
  });
});

describe('当日预算（dailyBudgetMinutes）', () => {
  it('运行分钟数累计到预算后拒绝新会话；UTC 日切后重新可用', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeProviderFetch(() => ({
      status: 201,
      body: { session_id: 'k-x', cdp_ws_url: 'wss://x' },
    }));
    const provider = makeProvider(fetchMock, { dailyBudgetMinutes: 9, now: () => nowMs });

    expect(provider.canAccept().ok).toBe(true);
    await provider.createSession({ sessionId: 's1' });
    nowMs += 10 * 60_000; // 跑 10 分钟 > 9 分钟预算
    await provider.closeSession('k-x');

    const refused = provider.canAccept();
    expect(refused.ok).toBe(false);
    expect(refused.reason).toContain('当日预算');

    // 次日（UTC 日切）：用量清零，重新可用
    nowMs += 24 * 60 * 60 * 1000;
    await provider.createSession({ sessionId: 's2' });
    expect(provider.canAccept().ok).toBe(true);
  });
});
