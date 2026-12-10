/**
 * provider 共用 HTTP 层（provider-http）单元测试。
 * 重点：超时（mock 不理会 signal 也得按时抛）、错误脱敏（URL / 键值对里的 token /
 * 厂商响应正文都不进错误信息）、安全提取厂商错误码、allowedStatuses、Retry-After 透传。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  providerRequest,
  RemoteProviderHttpError,
  sanitizeNetworkErrorMessage,
} from '../../../../../machine/remote-browser/providers/provider-http.js';
import { makeProviderFetch } from './fetch-mock.js';

const NAME = 'prov-test';
const ACTION = '创建云浏览器会话';

describe('sanitizeNetworkErrorMessage', () => {
  it('剥掉带 token 查询参数的 ws / http 地址', () => {
    const sanitized = sanitizeNetworkErrorMessage('connect ECONNRESET wss://prod.host/chromium?token=fake-token-123');
    expect(sanitized).not.toContain('fake-token-123');
    expect(sanitized).not.toContain('wss://');
    expect(sanitized).toContain('ECONNRESET');
  });

  it('剥掉键值对形式的密钥（token= / jwt= / apiKey=）', () => {
    expect(sanitizeNetworkErrorMessage('bad request: token=fake-token-123')).not.toContain('fake-token-123');
    expect(sanitizeNetworkErrorMessage('bad request: jwt=fake-jwt-abc')).not.toContain('fake-jwt-abc');
    expect(sanitizeNetworkErrorMessage('header apiKey: fake-key-xyz')).not.toContain('fake-key-xyz');
  });

  it('不含地址的普通错误信息原样保留', () => {
    expect(sanitizeNetworkErrorMessage('getaddrinfo ENOTFOUND api.example.com')).toBe(
      'getaddrinfo ENOTFOUND api.example.com'
    );
  });
});

describe('providerRequest', () => {
  it('成功：返回 status / ok / json', async () => {
    const { fetchMock, calls } = makeProviderFetch(() => ({ status: 201, body: { id: 'x1' } }));
    const response = await providerRequest(
      fetchMock as unknown as typeof fetch,
      NAME,
      ACTION,
      'https://api.example.com/x',
      {
        method: 'POST',
      }
    );
    expect(response.status).toBe(201);
    expect(response.ok).toBe(true);
    expect(await response.json()).toEqual({ id: 'x1' });
    expect(calls[0].url).toBe('https://api.example.com/x');
  });

  it('网络错误：脱敏后抛错（带 provider 名和动作，URL 里的 token 不出现）', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('fetch failed for wss://prod.host/chromium?token=fake-token-123');
    });
    let thrown: unknown;
    try {
      await providerRequest(fetchMock as unknown as typeof fetch, NAME, ACTION, 'https://api.example.com', {});
    } catch (error: unknown) {
      thrown = error;
    }
    expect(String(thrown)).toContain('[remote-browser:prov-test] 创建云浏览器会话失败（网络错误）');
    expect(String(thrown)).not.toContain('fake-token-123');
    expect(String(thrown)).not.toContain('wss://');
  });

  it('超时：mock 不理会 signal 时也按时抛「超时」错误', async () => {
    const fetchMock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });
    await expect(
      providerRequest(
        fetchMock as unknown as typeof fetch,
        NAME,
        ACTION,
        'https://api.example.com',
        {},
        { timeoutMs: 20 }
      )
    ).rejects.toThrow(/超时 20ms/);
  }, 10_000);

  it('超时后 signal 被中止（真 fetch 靠它取消底层请求，不是只不等了）', async () => {
    let receivedSignal: AbortSignal | undefined;
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      receivedSignal = init?.signal;
      // 模拟不理会 signal 的慢响应：Promise.race 先按超时拒绝，但 signal 必须已被 abort
      await new Promise((resolve) => setTimeout(resolve, 400));
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });
    await expect(
      providerRequest(
        fetchMock as unknown as typeof fetch,
        NAME,
        ACTION,
        'https://api.example.com',
        {},
        { timeoutMs: 20 }
      )
    ).rejects.toThrow(/超时 20ms/);
    expect(receivedSignal?.aborted).toBe(true);
  }, 10_000);

  it('非 2xx：抛 RemoteProviderHttpError 带状态码，响应正文不进错误信息', async () => {
    const { fetchMock } = makeProviderFetch(() => ({
      status: 401,
      body: { message: 'invalid key fake-token-123 issued' },
    }));
    let thrown: unknown;
    try {
      await providerRequest(fetchMock as unknown as typeof fetch, NAME, ACTION, 'https://api.example.com', {});
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RemoteProviderHttpError);
    const httpError = thrown as RemoteProviderHttpError;
    expect(httpError.status).toBe(401);
    expect(httpError.message).toContain('HTTP 401');
    expect(httpError.message).not.toContain('fake-token-123');
    expect(httpError.message).not.toContain('invalid key');
  });

  it('厂商错误码安全提取：短字符集的 code 收下，自由文本不收', async () => {
    const { fetchMock } = makeProviderFetch(() => ({
      status: 429,
      body: { code: 'QUOTA_EXCEEDED', message: 'daily quota gone fake-token-123' },
    }));
    let thrown: unknown;
    try {
      await providerRequest(fetchMock as unknown as typeof fetch, NAME, ACTION, 'https://api.example.com', {});
    } catch (error: unknown) {
      thrown = error;
    }
    const httpError = thrown as RemoteProviderHttpError;
    expect(httpError.message).toContain('QUOTA_EXCEEDED');
    expect(httpError.message).not.toContain('fake-token-123');
    expect(httpError.message).not.toContain('daily quota gone');
  });

  it('allowedStatuses 命中的状态码不抛（关闭时的 404 当成功）', async () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 404, body: {} }));
    const response = await providerRequest(
      fetchMock as unknown as typeof fetch,
      NAME,
      ACTION,
      'https://api.example.com',
      {},
      {
        allowedStatuses: [404],
      }
    );
    expect(response.status).toBe(404);
    expect(response.ok).toBe(false);
  });

  it('Retry-After 响应头透传到 RemoteProviderHttpError（冷却模块要用）', async () => {
    const { fetchMock } = makeProviderFetch(() => ({ status: 429, body: {}, headers: { 'retry-after': '90' } }));
    let thrown: unknown;
    try {
      await providerRequest(fetchMock as unknown as typeof fetch, NAME, ACTION, 'https://api.example.com', {});
    } catch (error: unknown) {
      thrown = error;
    }
    expect((thrown as RemoteProviderHttpError).retryAfterRaw).toBe('90');
  });

  it('JSON 解析失败（空 body 等）：json() 返回 null 不抛', async () => {
    const fetchMock = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => {
            throw new Error('unexpected end of json');
          },
        }) as unknown as Response
    );
    const response = await providerRequest(
      fetchMock as unknown as typeof fetch,
      NAME,
      ACTION,
      'https://api.example.com',
      {}
    );
    expect(await response.json()).toBeNull();
  });

  it('mock 响应没有 headers 时 header() 返回 undefined，不抛', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }) as unknown as Response);
    let thrown: unknown;
    try {
      await providerRequest(fetchMock as unknown as typeof fetch, NAME, ACTION, 'https://api.example.com', {});
    } catch (error: unknown) {
      thrown = error;
    }
    expect((thrown as RemoteProviderHttpError).retryAfterRaw).toBeUndefined();
  });
});
