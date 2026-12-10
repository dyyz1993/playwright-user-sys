/**
 * provider 测试共用的 fetch mock：响应带 status / json / headers（含 Retry-After 用例需要）。
 * 全部不打真网络。
 */
import { vi } from 'vitest';

export interface FakeResponseSpec {
  status: number;
  body?: unknown;
  /** 模拟响应头（header 名小写） */
  headers?: Record<string, string>;
}

export interface FetchCall {
  url: string;
  init?: RequestInit;
}

export function makeProviderFetch(responder: (call: FetchCall) => FakeResponseSpec | Promise<FakeResponseSpec>): {
  fetchMock: ReturnType<typeof vi.fn>;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call: FetchCall = { url: String(url), init };
    calls.push(call);
    const result = await responder(call);
    const headerMap = new Map(Object.entries(result.headers ?? {}));
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      headers: {
        get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
      },
      json: async () => result.body,
    } as Response;
  });
  return { fetchMock, calls };
}
