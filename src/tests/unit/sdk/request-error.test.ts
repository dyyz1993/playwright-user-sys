import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * SDK 请求失败时除了文案还带状态码和 Retry-After：
 * 503（并发已满 / 都过载）是「稍后重试」，调用方要能和其它失败区分开（issue #100）。
 */
const mockFetch = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({ default: (...args: unknown[]) => mockFetch(...args) }));

import { Client, SessionManager, isApiRequestError } from '../../../sdk/client.js';

function createManager(): SessionManager {
  return new Client({ apiKey: 'test-api-key', baseUrl: 'http://127.0.0.1:3000' }).sessions;
}

/** 响应头查找不区分大小写（和真实的 Headers 一致） */
function failedResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  const lowercased = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: false,
    status,
    statusText: 'Service Unavailable',
    headers: { get: (name: string) => lowercased[name.toLowerCase()] ?? null },
    json: async () => body,
  };
}

async function createError(): Promise<unknown> {
  return createManager()
    .create()
    .catch((error: unknown) => error);
}

describe('SDK —— 请求失败', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('503 + Retry-After：错误带 status 和 retryAfterSeconds，文案用服务端的 error', async () => {
    mockFetch.mockResolvedValue(
      failedResponse(503, { success: false, error: '所有机器并发已满，请稍后再试' }, { 'Retry-After': '30' })
    );

    const error = await createError();

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      message: '所有机器并发已满，请稍后再试',
      status: 503,
      retryAfterSeconds: 30,
    });
    expect(isApiRequestError(error)).toBe(true);
  });

  it('响应头没有 Retry-After 时只有 status，不带 retryAfterSeconds', async () => {
    mockFetch.mockResolvedValue(failedResponse(402, { success: false, error: '点数不足' }));

    const error = await createError();

    expect(error).toMatchObject({ message: '点数不足', status: 402 });
    expect(error).not.toHaveProperty('retryAfterSeconds');
  });

  it('响应体不是 JSON 时文案回落到「API 请求失败: 状态码」，status 照带', async () => {
    const response = failedResponse(502, undefined, { 'Retry-After': 'abc' });
    response.json = async () => {
      throw new SyntaxError('Unexpected token');
    };
    mockFetch.mockResolvedValue(response);

    const error = await createError();

    expect(error).toMatchObject({ message: 'API 请求失败: 502 Service Unavailable', status: 502 });
    // Retry-After 不是数字时不带
    expect(error).not.toHaveProperty('retryAfterSeconds');
  });

  it('isApiRequestError 不认普通 Error 和非 Error 值', () => {
    expect(isApiRequestError(new Error('x'))).toBe(false);
    expect(isApiRequestError(null)).toBe(false);
    expect(isApiRequestError({ status: 503 })).toBe(false);
  });
});
