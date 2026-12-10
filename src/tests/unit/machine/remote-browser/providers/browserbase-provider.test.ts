/**
 * Browserbase 远程浏览器 provider（PR-3）单元测试。
 * HTTP 全部 mock（fetchImpl 注入），不碰网：
 * - 创建：POST /v1/sessions、X-BB-API-Key 头、body {region, timeout, keepAlive: true}、返回 id/connectUrl
 * - 关闭：POST /v1/sessions/{id} + {"status":"REQUEST_RELEASE"}；404 当成功
 * - 错误脱敏与冷却（canAccept）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BrowserbaseRemoteBrowserProvider,
  BROWSERBASE_DEFAULT_REGION,
} from '../../../../../machine/remote-browser/providers/browserbase.js';
import { makeProviderFetch } from './fetch-mock.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

const FAKE_KEY = 'fake-browserbase-key';
const CONNECT_URL = 'wss://connect.browserbase.com/with/credentials?secret=fake-connect-secret';

function makeProvider(
  fetchMock: ReturnType<typeof vi.fn>,
  overrides: Partial<ConstructorParameters<typeof BrowserbaseRemoteBrowserProvider>[0]> = {}
): BrowserbaseRemoteBrowserProvider {
  return new BrowserbaseRemoteBrowserProvider({
    name: 'bb-main',
    apiKey: FAKE_KEY,
    maxConcurrent: 3,
    fetchImpl: fetchMock as unknown as typeof fetch,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createSession', () => {
  it('成功：POST /v1/sessions、X-BB-API-Key 头、默认区域 + keepAlive=true，返回 connectUrl', async () => {
    const { fetchMock, calls } = makeProviderFetch(() => ({
      status: 200,
      body: { id: 'bb-1', connectUrl: CONNECT_URL },
    }));
    const provider = makeProvider(fetchMock);

    const session = await provider.createSession({ sessionId: 'machine-s1' });

    expect(session.wsEndpoint).toBe(CONNECT_URL);
    expect(session.providerSessionId).toBe('bb-1');
    expect(calls[0].url).toBe('https://api.browserbase.com/v1/sessions');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers).toMatchObject({ 'X-BB-API-Key': FAKE_KEY });
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      region: BROWSERBASE_DEFAULT_REGION,
      timeout: 600,
      keepAlive: true,
    });
    expect(provider.activeCount()).toBe(1);
    // connectUrl 自带凭据，绝不进日志
    const logText = JSON.stringify([
      mockLogger.info.mock.calls,
      mockLogger.warn.mock.calls,
      mockLogger.error.mock.calls,
    ]);
    expect(logText).not.toContain('fake-connect-secret');
    expect(logText).not.toContain(FAKE_KEY);
    expect(logText).not.toContain('wss://');
  });

  it('region 可配置覆盖', async () => {
    const { fetchMock, calls } = makeProviderFetch(() => ({
      status: 200,
      body: { id: 'bb-2', connectUrl: 'wss://x' },
    }));
    const provider = makeProvider(fetchMock, { region: 'us-east-1' });
    await provider.createSession({ sessionId: 's' });
    expect(JSON.parse(String(calls[0].init?.body)).region).toBe('us-east-1');
  });

  it('timeout 由 maxSessionSeconds 换算并夹到 60–21600', async () => {
    const cases: Array<{ maxSessionSeconds: number | undefined; expected: number }> = [
      { maxSessionSeconds: undefined, expected: 600 },
      { maxSessionSeconds: 30, expected: 60 }, // 低于下限 60
      { maxSessionSeconds: 900, expected: 900 },
      { maxSessionSeconds: 999_999, expected: 21_600 },
    ];
    for (const item of cases) {
      const { fetchMock, calls } = makeProviderFetch(() => ({
        status: 200,
        body: { id: 'bb-x', connectUrl: 'wss://x' },
      }));
      const provider = makeProvider(fetchMock, { maxSessionSeconds: item.maxSessionSeconds });
      await provider.createSession({ sessionId: 's' });
      expect(JSON.parse(String(calls[0].init?.body)).timeout).toBe(item.expected);
    }
  });

  it('响应缺 connectUrl：抛错，不登记活跃会话', async () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 200, body: { id: 'bb-1' } }));
    const provider = makeProvider(fetchMock);
    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/connectUrl/);
    expect(provider.activeCount()).toBe(0);
  });
});

describe('closeSession', () => {
  it('POST /v1/sessions/{id} + REQUEST_RELEASE，活跃计数回落', async () => {
    // 创建和关闭都是 POST：按 URL 区分（关闭的路径以 /sessions/{id} 结尾）
    const { fetchMock, calls } = makeProviderFetch((call) =>
      /\/sessions\/[^/]+$/.test(String(call.url))
        ? { status: 200, body: { status: 'RELEASED' } }
        : { status: 200, body: { id: 'bb-1', connectUrl: 'wss://x' } }
    );
    const provider = makeProvider(fetchMock);
    await provider.createSession({ sessionId: 's1' });

    await provider.closeSession('bb-1');

    const closes = calls.filter((call) => String(call.url).includes('/bb-1'));
    expect(closes).toHaveLength(1);
    expect(closes[0].init?.method).toBe('POST');
    expect(JSON.parse(String(closes[0].init?.body))).toEqual({ status: 'REQUEST_RELEASE' });
    expect(provider.activeCount()).toBe(0);
  });

  it('404（远端已经没了）当成功，不抛错', async () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 404, body: {} }));
    const provider = makeProvider(fetchMock);
    await expect(provider.closeSession('gone')).resolves.toBeUndefined();
  });

  it('非 2xx（非 404）：抛带 provider 名和状态码的错误，正文不出现', async () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 500, body: { message: 'oops fake-browserbase-key' } }));
    const provider = makeProvider(fetchMock);
    let thrown: unknown;
    try {
      await provider.closeSession('bb-1');
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).toContain('HTTP 500');
    expect(String(thrown)).not.toContain(FAKE_KEY);
    expect(String(thrown)).not.toContain('oops');
  });
});

describe('listSessions', () => {
  it('listSessions 走 GET /v1/sessions', async () => {
    const { fetchMock, calls } = makeProviderFetch(() => ({ status: 200, body: [] }));
    const provider = makeProvider(fetchMock);
    await provider.listSessions();
    expect(calls[0].url).toBe('https://api.browserbase.com/v1/sessions');
    expect(calls[0].init?.method).toBe('GET');
  });
});

describe('失败后冷却（canAccept）', () => {
  it('创建 429 后冷却（Retry-After 优先），到期恢复', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeProviderFetch(() => ({
      status: 429,
      body: { message: 'rate limited fake-browserbase-key' },
      headers: { 'retry-after': '90' },
    }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    let thrown: unknown;
    try {
      await provider.createSession({ sessionId: 's1' });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).toContain('HTTP 429');
    expect(String(thrown)).not.toContain(FAKE_KEY);
    expect(String(thrown)).not.toContain('rate limited');
    expect(provider.canAccept().ok).toBe(false);

    // Retry-After=90：60 秒时仍在冷却，91 秒后恢复
    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(false);
    nowMs += 31_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('创建 403 后冷却 10 分钟，reason 里只有状态码', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeProviderFetch(() => ({ status: 403, body: {} }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/403/);
    nowMs += 60_000;
    const rejected = provider.canAccept();
    expect(rejected.ok).toBe(false);
    expect(rejected.reason).toContain('鉴权失败 HTTP 403');
    nowMs += 600_000;
    expect(provider.canAccept().ok).toBe(true);
  });
});
