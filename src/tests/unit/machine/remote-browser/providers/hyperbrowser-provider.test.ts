/**
 * Hyperbrowser 远程浏览器 provider（PR-3）单元测试。
 * HTTP 全部 mock（fetchImpl 注入），不碰网：
 * - 创建：POST /session、x-api-key 头、body {timeoutMinutes, useStealth: false}、region 缺省不传
 * - wsEndpoint 追加 keepAlive=true：已带查询参数时用 & 衔接
 * - 关闭：PUT /session/{id}/stop；404 当成功
 * - 错误脱敏与冷却（canAccept）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  HyperbrowserRemoteBrowserProvider,
  appendQueryParam,
} from '../../../../../machine/remote-browser/providers/hyperbrowser.js';
import { makeProviderFetch } from './fetch-mock.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

const FAKE_KEY = 'fake-hyperbrowser-key';

function makeProvider(
  fetchMock: ReturnType<typeof vi.fn>,
  overrides: Partial<ConstructorParameters<typeof HyperbrowserRemoteBrowserProvider>[0]> = {}
): HyperbrowserRemoteBrowserProvider {
  return new HyperbrowserRemoteBrowserProvider({
    name: 'hb-main',
    apiKey: FAKE_KEY,
    maxConcurrent: 2,
    fetchImpl: fetchMock as unknown as typeof fetch,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('appendQueryParam', () => {
  it('无查询参数：用 ? 追加', () => {
    expect(appendQueryParam('wss://host/ws', 'keepAlive', 'true')).toBe('wss://host/ws?keepAlive=true');
  });

  it('已有查询参数：用 & 追加（不是第二个 ?）', () => {
    expect(appendQueryParam('wss://host/ws?jwt=fake-jwt', 'keepAlive', 'true')).toBe(
      'wss://host/ws?jwt=fake-jwt&keepAlive=true'
    );
  });

  it('悬空的 ? 或 &：直接衔接', () => {
    expect(appendQueryParam('wss://host/ws?', 'keepAlive', 'true')).toBe('wss://host/ws?keepAlive=true');
    expect(appendQueryParam('wss://host/ws?a=1&', 'keepAlive', 'true')).toBe('wss://host/ws?a=1&keepAlive=true');
  });
});

describe('createSession', () => {
  it('成功：POST /session、x-api-key 头、body {timeoutMinutes, useStealth: false}（region 缺省不传），wsEndpoint 追加 keepAlive=true', async () => {
    const { fetchMock, calls } = makeProviderFetch(() => ({
      status: 201,
      body: { id: 'hb-1', wsEndpoint: 'wss://client.hyperbrowser.ai/ws' },
    }));
    const provider = makeProvider(fetchMock);

    const session = await provider.createSession({ sessionId: 'machine-s1' });

    expect(session.wsEndpoint).toBe('wss://client.hyperbrowser.ai/ws?keepAlive=true');
    expect(session.providerSessionId).toBe('hb-1');
    expect(calls[0].url).toBe('https://api.hyperbrowser.ai/api/session');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers).toMatchObject({ 'x-api-key': FAKE_KEY });
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ timeoutMinutes: 10, useStealth: false });
    expect(provider.activeCount()).toBe(1);
    const logText = JSON.stringify([
      mockLogger.info.mock.calls,
      mockLogger.warn.mock.calls,
      mockLogger.error.mock.calls,
    ]);
    expect(logText).not.toContain(FAKE_KEY);
    expect(logText).not.toContain('wss://');
  });

  it('wsEndpoint 已带查询参数（如 jwt）：keepAlive=true 用 & 追加，且不进日志', async () => {
    const { fetchMock } = makeProviderFetch(() => ({
      status: 201,
      body: { id: 'hb-2', wsEndpoint: 'wss://client.hyperbrowser.ai/ws?jwt=fake-jwt-payload' },
    }));
    const provider = makeProvider(fetchMock);
    const session = await provider.createSession({ sessionId: 's' });
    expect(session.wsEndpoint).toBe('wss://client.hyperbrowser.ai/ws?jwt=fake-jwt-payload&keepAlive=true');
    expect(session.wsEndpoint.indexOf('?')).toBe(session.wsEndpoint.lastIndexOf('?'));
    const logText = JSON.stringify(mockLogger.info.mock.calls);
    expect(logText).not.toContain('fake-jwt-payload');
  });

  it('timeoutMinutes 由 maxSessionSeconds 向下取整（不超上限），夹到 1–720', async () => {
    const cases: Array<{ maxSessionSeconds: number | undefined; expected: number }> = [
      { maxSessionSeconds: undefined, expected: 10 },
      { maxSessionSeconds: 90, expected: 1 }, // 1.5 分钟向下取整为 1
      { maxSessionSeconds: 600, expected: 10 },
      { maxSessionSeconds: 999_999, expected: 720 },
    ];
    for (const item of cases) {
      const { fetchMock, calls } = makeProviderFetch(() => ({
        status: 201,
        body: { id: 'hb-x', wsEndpoint: 'wss://x' },
      }));
      const provider = makeProvider(fetchMock, { maxSessionSeconds: item.maxSessionSeconds });
      await provider.createSession({ sessionId: 's' });
      expect(JSON.parse(String(calls[0].init?.body)).timeoutMinutes).toBe(item.expected);
    }
  });

  it('配置了 region 时放进 body', async () => {
    const { fetchMock, calls } = makeProviderFetch(() => ({
      status: 201,
      body: { id: 'hb-3', wsEndpoint: 'wss://x' },
    }));
    const provider = makeProvider(fetchMock, { region: 'europe-west' });
    await provider.createSession({ sessionId: 's' });
    expect(JSON.parse(String(calls[0].init?.body)).region).toBe('europe-west');
  });

  it('响应缺 wsEndpoint：抛错，不登记活跃会话', async () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 200, body: { id: 'hb-1' } }));
    const provider = makeProvider(fetchMock);
    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/wsEndpoint/);
    expect(provider.activeCount()).toBe(0);
  });
});

describe('closeSession', () => {
  it('PUT /session/{id}/stop，活跃计数回落', async () => {
    const { fetchMock, calls } = makeProviderFetch((call) =>
      call.init?.method === 'PUT'
        ? { status: 200, body: {} }
        : { status: 201, body: { id: 'hb-1', wsEndpoint: 'wss://x' } }
    );
    const provider = makeProvider(fetchMock);
    await provider.createSession({ sessionId: 's1' });

    await provider.closeSession('hb-1');

    const stops = calls.filter((call) => String(call.url).includes('/hb-1'));
    expect(stops).toHaveLength(1);
    expect(stops[0].init?.method).toBe('PUT');
    expect(stops[0].url).toBe('https://api.hyperbrowser.ai/api/session/hb-1/stop');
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
    await expect(provider.closeSession('hb-1')).rejects.toThrow(/\[remote-browser:hb-main\].*500/);
  });
});

describe('listSessions', () => {
  it('listSessions 走 GET /sessions', async () => {
    const { fetchMock, calls } = makeProviderFetch(() => ({ status: 200, body: [] }));
    const provider = makeProvider(fetchMock);
    await provider.listSessions();
    expect(calls[0].url).toBe('https://api.hyperbrowser.ai/api/sessions');
    expect(calls[0].init?.method).toBe('GET');
  });
});

describe('失败后冷却（canAccept）', () => {
  it('创建 500 后冷却，默认 60 秒后恢复；错误与日志都不含 key 和响应正文', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeProviderFetch(() => ({
      status: 500,
      body: { message: 'boom fake-hyperbrowser-key' },
    }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    let thrown: unknown;
    try {
      await provider.createSession({ sessionId: 's1' });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).toContain('HTTP 500');
    expect(String(thrown)).not.toContain(FAKE_KEY);
    expect(String(thrown)).not.toContain('boom');
    expect(provider.canAccept().ok).toBe(false);
    expect(provider.canAccept().reason).not.toContain(FAKE_KEY);

    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(true);
  });

  it('创建 401 后冷却 10 分钟', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchMock } = makeProviderFetch(() => ({ status: 401, body: {} }));
    const provider = makeProvider(fetchMock, { now: () => nowMs });

    await expect(provider.createSession({ sessionId: 's1' })).rejects.toThrow(/401/);
    nowMs += 60_000;
    expect(provider.canAccept().ok).toBe(false);
    nowMs += 600_000;
    expect(provider.canAccept().ok).toBe(true);
  });
});
