import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * SDK 对「会话已结束」信号的处理（issue #108）：拿到 410 就抛一个好辨认的 SessionEndedError，
 * 调用方据此停止重连、重新建会话。SDK 不负责建立 / 重连 WebSocket（端点交给调用方自己的
 * playwright / puppeteer），所以「不重试」在 SDK 里体现为：不把它包装成可重试的错误。
 */
const mockFetch = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({ default: (...args: unknown[]) => mockFetch(...args) }));

import {
  Client,
  SessionEndedError,
  isSessionEndedError,
  isSessionEndedUpgrade,
  sessionEndedFromResponse,
  isApiRequestError,
  type ApiRequestError,
} from '../../../sdk/client.js';

function failedResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  const lowercased = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: false,
    status,
    statusText: 'Gone',
    headers: { get: (name: string) => lowercased[name.toLowerCase()] ?? null },
    json: async () => body,
  };
}

async function capture(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error: unknown) => error);
}

describe('SDK —— 会话已结束的信号', () => {
  const client = new Client({ apiKey: 'TEST-FAKE-SDK-KEY', baseUrl: 'http://127.0.0.1:3000' });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('SD-01: REST 返回 410 + X-Session-Ended → 抛 SessionEndedError，带 status / reason / kind', async () => {
    mockFetch.mockResolvedValue(
      failedResponse(
        410,
        { error: 'session_ended', message: '会话已结束' },
        { 'X-Session-Ended': 'session_ended', 'X-Session-Status': 'expired', 'X-Session-Reason': 'idle_timeout' }
      )
    );

    const error = await capture(client.sessions.get('sid-1'));

    expect(error).toBeInstanceOf(SessionEndedError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      kind: 'session_ended',
      sessionStatus: 'expired',
      reason: 'idle_timeout',
      status: 410,
    });
    expect((error as SessionEndedError).name).toBe('SessionEndedError');
    expect(isApiRequestError(error)).toBe(true);
    expect((error as ApiRequestError).retryAfterSeconds).toBeUndefined();
    expect((error as Error).message).toBe('会话已结束');
    expect(isSessionEndedError(error)).toBe(true);
    expect(isSessionEndedError(new Error('x'))).toBe(false);
  });

  it('SD-02: 头被中间代理剥掉时，按状态码 + 正文里的约定值认出来', async () => {
    mockFetch.mockResolvedValue(failedResponse(410, { error: 'session_not_found', message: '会话不存在或已结束' }));

    const error = await capture(client.sessions.get('sid-1'));

    expect(error).toBeInstanceOf(SessionEndedError);
    expect(error).toMatchObject({ kind: 'session_not_found', sessionStatus: undefined, reason: undefined });
  });

  it('SD-03: 没有约定信号的 410 还是普通请求错误，不被当成会话结束', async () => {
    mockFetch.mockResolvedValue(failedResponse(410, { error: '资源已下线' }));

    const error = await capture(client.sessions.get('sid-1'));

    expect(error).not.toBeInstanceOf(SessionEndedError);
    expect(error).toMatchObject({ status: 410, message: '资源已下线' });
  });

  it('SD-04: 连接被拒这类网络错误原样抛出（不是 SessionEndedError），不吞也不改', async () => {
    const networkError = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3000'), { code: 'ECONNREFUSED' });
    mockFetch.mockRejectedValue(networkError);

    const error = await capture(client.sessions.get('sid-1'));

    expect(error).toBe(networkError);
    expect(isSessionEndedError(error)).toBe(false);
  });

  it('SD-04b: 503 等可重试的错误照旧是普通请求错误（带 Retry-After），不会被当成会话结束', async () => {
    mockFetch.mockResolvedValue(
      failedResponse(503, { error: '所有机器并发已满，请稍后再试' }, { 'Retry-After': '30' })
    );

    const error = await capture(client.sessions.create());

    expect(error).not.toBeInstanceOf(SessionEndedError);
    expect(error).toMatchObject({ status: 503, retryAfterSeconds: 30 });
  });

  it('SD-05: 判断升级响应的两种方式：状态码，或约定的头', () => {
    expect(isSessionEndedUpgrade(410, null)).toBe(true);
    expect(isSessionEndedUpgrade(502, 'session_not_found')).toBe(true);
    expect(isSessionEndedUpgrade(502, 'session_ended')).toBe(true);
    expect(isSessionEndedUpgrade(404, null)).toBe(false);
    expect(isSessionEndedUpgrade(503, null)).toBe(false);
  });

  it('SD-06: sessionEndedFromResponse 从响应头读出信号；不是会话结束返回 null', () => {
    const headers: Record<string, string> = {
      'x-session-ended': 'session_ended',
      'x-session-status': 'disconnected',
      'x-session-reason': 'keepalive_expired',
      'x-session-id': 'sid-9',
    };
    const get = (name: string) => headers[name.toLowerCase()] ?? null;

    expect(sessionEndedFromResponse(410, get)).toEqual({
      kind: 'session_ended',
      status: 'disconnected',
      reason: 'keepalive_expired',
      sessionId: 'sid-9',
    });
    expect(sessionEndedFromResponse(410, () => null)).toEqual({ kind: 'session_ended' });
    expect(sessionEndedFromResponse(404, () => null)).toBeNull();
  });
});
