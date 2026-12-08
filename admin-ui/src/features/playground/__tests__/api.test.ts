import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { ApiError } from '@/api/errors';
import {
  fetchUserApiKey,
  getPlaygroundEndpoint,
  lookupUser,
  PLAYGROUND_ENDPOINTS,
  searchUsers,
  sendPlaygroundRequest,
  TEST_CONNECTION_TARGETS,
  adminSessionQueryKey,
  useAdminSessionDetail,
  useCreatePlaygroundUser,
  useMyApiKey,
  useReleaseAdminSessionMutation,
  useResetMyApiKeyMutation,
  useSendPlaygroundRequestMutation,
} from '../api';
import { DEFAULT_ENDPOINT_ID, ENDPOINT_GROUPS, LIVE_POLL_INTERVAL_MS, NETWORK_ERROR_TEXT } from '../constants';
import type { PlaygroundEndpoint, PlaygroundResponse } from '../types';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
}));

const mockedGet = vi.mocked(client.GET);
const mockedPost = vi.mocked(client.POST);

const BASE = 'https://console.example.com';
const SECRET = 'sk-real-1234567890';

function endpoint(id: string): PlaygroundEndpoint {
  const found = getPlaygroundEndpoint(id);
  if (!found) throw new Error(`端点目录里没有 ${id}`);
  return found;
}

function note(id: string): string | undefined {
  return getPlaygroundEndpoint(id)?.note;
}

/** 成功返回一个真实 Response 的假 fetch */
function okFetch(status: number, bodyText: string, statusText = '') {
  return vi.fn(async (_input: string, _init: RequestInit) => new Response(bodyText, { status, statusText }));
}

/** 一直挂起、直到被取消的假 fetch */
function pendingFetch() {
  return vi.fn(
    (_input: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })
  );
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return { Wrapper, queryClient };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PLAYGROUND_ENDPOINTS', () => {
  it('与设计里的 11 个端点一致（id、方法、路径、鉴权方式、请求体）', () => {
    expect(PLAYGROUND_ENDPOINTS.map((e) => [e.id, e.method, e.path, e.auth, e.bodyMode])).toEqual([
      ['auth-verify', 'GET', '/api/auth/verify', 'apiKey', 'none'],
      ['auth-login', 'POST', '/api/auth/login', 'cookie', 'json'],
      ['session-create', 'POST', '/api/sessions', 'apiKey', 'json'],
      ['session-list', 'GET', '/api/sessions', 'apiKey', 'none'],
      ['session-get', 'GET', '/api/sessions/{id}', 'apiKey', 'none'],
      ['session-release', 'POST', '/api/sessions/{id}/release', 'apiKey', 'none'],
      ['session-screenshot', 'GET', '/api/sessions/{id}/screenshot', 'apiKey', 'none'],
      ['me-get', 'GET', '/api/users/me', 'apiKey', 'none'],
      ['me-put', 'PUT', '/api/users/me', 'cookie', 'json'],
      ['file-list', 'GET', '/api/files', 'cookie', 'none'],
      ['file-upload', 'POST', '/api/files/upload', 'cookie', 'file'],
    ]);
  });

  it('id 唯一，默认端点 auth-verify 在目录里', () => {
    const ids = PLAYGROUND_ENDPOINTS.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(DEFAULT_ENDPOINT_ID).toBe('auth-verify');
    expect(ids).toContain(DEFAULT_ENDPOINT_ID);
    expect(getPlaygroundEndpoint('no-such-endpoint')).toBeUndefined();
  });

  it('只有登录端点是只作说明的卡片（不能从这里发送）', () => {
    expect(PLAYGROUND_ENDPOINTS.filter((e) => e.displayOnly).map((e) => e.id)).toEqual(['auth-login']);
  });

  it('4 个分组都有端点，每个端点的分组都在清单里', () => {
    const groups = [...new Set(PLAYGROUND_ENDPOINTS.map((e) => e.group))].sort();
    expect(groups).toEqual([...ENDPOINT_GROUPS].sort());
    expect(ENDPOINT_GROUPS).toEqual(['auth', 'sessions', 'me', 'files']);
  });

  it('路径里的 {name} 和 params 一一对应', () => {
    for (const item of PLAYGROUND_ENDPOINTS) {
      const names = [...item.path.matchAll(/\{([a-zA-Z]+)\}/g)].map((match) => match[1]);
      expect(item.params.map((param) => param.name)).toEqual(names);
    }
  });

  it('每个端点都有名称和说明；只有 JSON 模式的端点带默认请求体', () => {
    expect(PLAYGROUND_ENDPOINTS.filter((e) => e.bodyMode === 'json').map((e) => e.id)).toEqual([
      'auth-login',
      'session-create',
      'me-put',
    ]);
    for (const item of PLAYGROUND_ENDPOINTS) {
      expect(item.summary.length).toBeGreaterThan(0);
      expect(item.description.length).toBeGreaterThan(0);
      if (item.bodyMode === 'json') {
        expect(item.bodySample.length).toBeGreaterThan(0);
      } else {
        expect(item.bodySample).toBe('');
      }
    }
    expect(endpoint('session-create').bodySample).toBe('{}');
    expect(endpoint('auth-login').bodySample).toContain('YOUR_USERNAME');
    expect(endpoint('auth-login').bodySample).toContain('YOUR_PASSWORD');
  });

  it('提醒文案与设计一致，其它端点没有提醒', () => {
    expect(note('auth-login')).toContain('只作说明');
    expect(note('session-create')).toBe('每个 IP 每分钟最多 20 次；创建会话会消耗积分，直到会话结束');
    expect(note('session-release')).toBe('结束后不可恢复');
    expect(note('file-upload')).toBe('每个 IP 每分钟最多 10 次；单个文件不超过 100 MB');
    expect(note('auth-verify')).toBe('');
    expect(note('session-get')).toBe('');
  });

  it('创建会话的字段提示列出接口契约里的可选字段（源码里那个存储字段名是拆开拼的，这里核对拼对了）', () => {
    const hint = endpoint('session-create').bodyHint ?? '';
    for (const field of [
      'userAgent',
      'proxy',
      'proxyBypass',
      'cookies',
      'localStorage',
      'viewport',
      'storageStatePath',
      'storageState',
      'sharedUserData',
      'timezone',
      'browserArgs',
    ]) {
      expect(hint).toContain(field);
    }
    expect(endpoint('me-put').bodyHint).toContain('webhook_url');
  });

  it('「测试连接」三项：前两项不带凭证，第三项带 API Key', () => {
    expect(TEST_CONNECTION_TARGETS.map((t) => [t.id, t.label, t.spec.method, t.spec.path, t.spec.auth])).toEqual([
      ['apiRoot', 'API 根 /api', 'GET', '/api', 'none'],
      ['health', '健康检查 /health', 'GET', '/health', 'none'],
      ['apiKey', 'API Key 认证 /api/auth/verify', 'GET', '/api/auth/verify', 'apiKey'],
    ]);
  });
});

describe('sendPlaygroundRequest', () => {
  it('apiKey 鉴权：地址 = 基地址 + 编码后的路径，带 x-api-key，不带 Cookie', async () => {
    const bodyText = '{"success":true,"data":{"id":1}}';
    const fetchImpl = okFetch(200, bodyText, 'OK');

    const result = await sendPlaygroundRequest(
      { spec: endpoint('session-get'), apiBaseUrl: BASE, apiKey: SECRET, pathParams: { id: 'a b' } },
      { fetchImpl }
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://console.example.com/api/sessions/a%20b');
    expect(init).toEqual(
      expect.objectContaining({
        method: 'GET',
        headers: { 'x-api-key': SECRET },
        credentials: 'omit',
        body: undefined,
      })
    );
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      ok: true,
      status: 200,
      statusText: 'OK',
      durationMs: expect.any(Number),
      sizeBytes: byteLength(bodyText),
      bodyText,
      body: { success: true, data: { id: 1 } },
      errorText: '',
      cancelled: false,
    });
  });

  it('cookie 鉴权：不加凭证头，credentials = same-origin（浏览器自动带 Cookie）', async () => {
    const fetchImpl = okFetch(200, '{"success":true}');

    await sendPlaygroundRequest(
      { spec: endpoint('me-put'), apiBaseUrl: BASE, apiKey: SECRET, body: '{"email":null}' },
      { fetchImpl }
    );

    const [, init] = fetchImpl.mock.calls[0];
    expect(init).toEqual(
      expect.objectContaining({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: '{"email":null}',
      })
    );
  });

  it('「测试连接」的前两项：即使传了 Key 也不带凭证头，不带 Cookie', async () => {
    const fetchImpl = okFetch(200, '{"status":"ok"}');
    const health = TEST_CONNECTION_TARGETS.find((item) => item.id === 'health');
    if (!health) throw new Error('缺少 health 目标');

    await sendPlaygroundRequest({ spec: health.spec, apiBaseUrl: BASE, apiKey: SECRET }, { fetchImpl });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://console.example.com/health');
    expect(init).toEqual(expect.objectContaining({ method: 'GET', headers: {}, credentials: 'omit' }));
  });

  it('文件上传：FormData 的字段名是 file，不设 Content-Type', async () => {
    const fetchImpl = okFetch(201, '{"success":true}');
    const file = new File(['hello'], 'a.txt', { type: 'text/plain' });

    await sendPlaygroundRequest({ spec: endpoint('file-upload'), apiBaseUrl: BASE, file }, { fetchImpl });

    const [, init] = fetchImpl.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({});
    expect(init.credentials).toBe('same-origin');
    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const picked = form.get('file') as File;
    expect(picked.name).toBe('a.txt');
  });

  it('非 2xx 不算异常：原样返回状态码和响应体', async () => {
    const bodyText = '{"success":false,"error":"会话不存在"}';
    const fetchImpl = okFetch(404, bodyText, 'Not Found');

    const result = await sendPlaygroundRequest(
      { spec: endpoint('session-release'), apiBaseUrl: BASE, apiKey: 'k', pathParams: { id: 'x' } },
      { fetchImpl }
    );

    expect(result).toMatchObject({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      body: { success: false, error: '会话不存在' },
      errorText: '',
      cancelled: false,
    });
  });

  it('响应不是 JSON 时 body 为 undefined、bodyText 原样保留；大小按字节算', async () => {
    const fetchImpl = okFetch(200, '你好');

    const result = await sendPlaygroundRequest(
      { spec: endpoint('session-screenshot'), apiBaseUrl: BASE, apiKey: 'k', pathParams: { id: 'x' } },
      { fetchImpl }
    );

    expect(result.body).toBeUndefined();
    expect(result.bodyText).toBe('你好');
    expect(result.sizeBytes).toBe(6);
  });

  it('网络错误：status 0 + 固定说明，结果里不带请求头和 API Key', async () => {
    const fetchImpl = vi.fn(async (_input: string, init: RequestInit) => {
      throw new Error(`boom ${JSON.stringify(init.headers)}`);
    });

    const result = await sendPlaygroundRequest(
      { spec: endpoint('auth-verify'), apiBaseUrl: BASE, apiKey: SECRET },
      { fetchImpl }
    );

    expect(result).toMatchObject({
      ok: false,
      status: 0,
      statusText: '',
      sizeBytes: 0,
      bodyText: '',
      body: undefined,
      cancelled: false,
      errorText: NETWORK_ERROR_TEXT,
    });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('被取消：cancelled = true，没有错误说明', async () => {
    const controller = new AbortController();
    const fetchImpl = pendingFetch();

    const pending = sendPlaygroundRequest(
      { spec: endpoint('auth-verify'), apiBaseUrl: BASE, apiKey: 'k' },
      { fetchImpl, signal: controller.signal }
    );
    controller.abort();
    const result = await pending;

    expect(result).toMatchObject({ ok: false, status: 0, cancelled: true, errorText: '' });
  });

  it('发起前就已经取消时不发请求', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = okFetch(200, '{}');

    const result = await sendPlaygroundRequest(
      { spec: endpoint('auth-verify'), apiBaseUrl: BASE, apiKey: 'k' },
      { fetchImpl, signal: controller.signal }
    );

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.cancelled).toBe(true);
  });

  it('没有 API Key 时不带 x-api-key（界面会先拦住，这里只是兜底）', async () => {
    const fetchImpl = okFetch(401, '{"success":false,"error":"未授权"}');

    const result = await sendPlaygroundRequest(
      { spec: endpoint('auth-verify'), apiBaseUrl: BASE, apiKey: null },
      { fetchImpl }
    );

    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers).toEqual({});
    expect(result.status).toBe(401);
  });
});

describe('useMyApiKey', () => {
  it('请求 GET /api/users/me/api-key，返回 data.api_key，缓存键固定为 [auth, my-api-key]', async () => {
    const apiKey = 'sk-1234567890abcdef';
    mockedGet.mockResolvedValueOnce({
      data: { success: true, data: { api_key: apiKey } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { Wrapper, queryClient } = createWrapper();
    const { result } = renderHook(() => useMyApiKey(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toBe(apiKey);
    expect(mockedGet).toHaveBeenCalledWith('/api/users/me/api-key', expect.any(Object));
    expect(queryClient.getQueryData(['auth', 'my-api-key'])).toBe(apiKey);
  });

  it('api_key 为 null 时返回 null（还没有 Key）', async () => {
    mockedGet.mockResolvedValueOnce({
      data: { success: true, data: { api_key: null } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useMyApiKey(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toBeNull();
  });

  it('接口失败时抛出带后端文案的 ApiError', async () => {
    mockedGet.mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: '未授权' },
      response: new Response(null, { status: 401 }),
    } as never);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useMyApiKey(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(result.current.error).toBeInstanceOf(ApiError);
    expect(result.current.error?.message).toBe('未授权');
  });
});

describe('useResetMyApiKeyMutation', () => {
  it('重置后让 [playground] 与 [auth, my-api-key] 失效，并立刻写入新 Key', async () => {
    const newKey = 'new-key-111111';
    mockedPost.mockResolvedValueOnce({
      data: { success: true, data: { api_key: newKey } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { Wrapper, queryClient } = createWrapper();
    queryClient.setQueryData(['auth', 'my-api-key'], 'old-key-000000');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useResetMyApiKeyMutation(), { wrapper: Wrapper });

    await expect(result.current.mutateAsync()).resolves.toBe(newKey);

    expect(mockedPost).toHaveBeenCalledWith('/api/users/me/apikey/regenerate');
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['playground'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['auth', 'my-api-key'] });
    expect(queryClient.getQueryData(['auth', 'my-api-key'])).toBe(newKey);
  });

  it('失败时抛出 ApiError（429 用后端文案）', async () => {
    mockedPost.mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: '操作过于频繁，请稍后再试' },
      response: new Response(null, { status: 429 }),
    } as never);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useResetMyApiKeyMutation(), { wrapper: Wrapper });

    await expect(result.current.mutateAsync()).rejects.toBeInstanceOf(ApiError);
    await waitFor(() => expect(result.current.error?.message).toBe('操作过于频繁，请稍后再试'));
  });
});

describe('useSendPlaygroundRequestMutation', () => {
  it('把 sendPlaygroundRequest 包成 mutation：返回响应并写进 data', async () => {
    vi.stubGlobal('fetch', okFetch(200, '{"success":true}'));
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useSendPlaygroundRequestMutation(), { wrapper: Wrapper });

    let settled: PlaygroundResponse | undefined;
    act(() => {
      void result.current.mutateAsync({ spec: endpoint('auth-verify'), apiBaseUrl: BASE, apiKey: 'k' }).then((res) => {
        settled = res;
      });
    });

    await waitFor(() => expect(settled).toBeDefined());
    expect(settled).toMatchObject({ ok: true, status: 200, body: { success: true } });
    expect(result.current.data).toEqual(settled);
    expect(result.current.isPending).toBe(false);
  });

  it('进行中 cancel() 会中止请求，结果标记为已取消', async () => {
    const fetchImpl = pendingFetch();
    vi.stubGlobal('fetch', fetchImpl);
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useSendPlaygroundRequestMutation(), { wrapper: Wrapper });

    let settled: PlaygroundResponse | undefined;
    act(() => {
      void result.current.mutateAsync({ spec: endpoint('auth-verify'), apiBaseUrl: BASE, apiKey: 'k' }).then((res) => {
        settled = res;
      });
    });

    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    expect(result.current.isPending).toBe(true);
    const [, init] = fetchImpl.mock.calls[0];

    act(() => result.current.cancel());

    await waitFor(() => expect(settled).toBeDefined());
    expect(settled).toMatchObject({ ok: false, status: 0, cancelled: true });
    expect(init.signal?.aborted).toBe(true);
  });
});

describe('useCreatePlaygroundUser（快速创建用户）', () => {
  const body = { username: 'test_alice', password: 'Secret123abc', role: 'user' as const, credits: 0 };
  const created = {
    id: 42,
    username: 'test_alice',
    email: null,
    role: 'user',
    status: 'active',
    credits: 0,
    api_key: 'pk_new_42',
  };

  it('POST /api/admin/users（请求体原样发出），返回接口的 data；成功后让 [users] 失效', async () => {
    mockedPost.mockResolvedValueOnce({
      data: { success: true, message: '创建成功', data: created },
      error: undefined,
      response: new Response(null, { status: 201 }),
    } as never);
    const { Wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useCreatePlaygroundUser(), { wrapper: Wrapper });

    await expect(result.current.mutateAsync(body)).resolves.toEqual(created);

    expect(mockedPost).toHaveBeenCalledWith('/api/admin/users', { body });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['users'] });
  });

  it('409 时抛出带后端文案的 ApiError', async () => {
    mockedPost.mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: '用户名已存在' },
      response: new Response(null, { status: 409 }),
    } as never);
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useCreatePlaygroundUser(), { wrapper: Wrapper });

    await expect(result.current.mutateAsync(body)).rejects.toBeInstanceOf(ApiError);
    await waitFor(() => expect(result.current.error?.message).toBe('用户名已存在'));
  });
});

describe('searchUsers / lookupUser（给共享 UserSelect 注入的两个函数）', () => {
  const signal = new AbortController().signal;
  const items = [
    {
      id: 7,
      username: 'zhangwei',
      email: null,
      role: 'user',
      status: 'active',
      credits: 30,
      created_at: '2026-12-01T00:00:00.000Z',
      has_api_key: true,
    },
    {
      id: 8,
      username: 'li_nokey',
      email: null,
      role: 'user',
      status: 'active',
      credits: 5,
      created_at: '2026-12-01T00:00:00.000Z',
      has_api_key: false,
    },
  ];

  function listResponse() {
    return {
      data: { success: true, data: { items, total: 2, page: 1, limit: 20, totalPages: 1 } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never;
  }

  it("searchUsers('')：page=1、limit=20、sort=username、order=asc，不带 search；signal 原样传给请求", async () => {
    mockedGet.mockResolvedValueOnce(listResponse());

    const users = await searchUsers('', signal);

    expect(mockedGet).toHaveBeenCalledWith('/api/admin/users', {
      params: { query: { page: '1', limit: '20', sort: 'username', order: 'asc' } },
      signal,
    });
    // 返回值只含 id、username、credits；没有 Key 的用户带 disabledReason（AC-playground-59）
    expect(users).toEqual([
      { id: 7, username: 'zhangwei', credits: 30 },
      { id: 8, username: 'li_nokey', credits: 5, disabledReason: '没有 API Key' },
    ]);
  });

  it("searchUsers(' li ')：关键字去掉首尾空格后放进 search", async () => {
    mockedGet.mockResolvedValueOnce(listResponse());

    await searchUsers(' li ', signal);

    expect(mockedGet).toHaveBeenCalledWith(
      '/api/admin/users',
      expect.objectContaining({
        params: { query: { page: '1', limit: '20', sort: 'username', order: 'asc', search: 'li' } },
      })
    );
  });

  it('searchUsers 失败时抛出带后端文案的 ApiError', async () => {
    mockedGet.mockResolvedValue({
      data: undefined,
      error: { success: false, error: '操作过于频繁，请稍后再试' },
      response: new Response(null, { status: 429 }),
    } as never);

    await expect(searchUsers('', signal)).rejects.toBeInstanceOf(ApiError);
    await expect(searchUsers('', signal)).rejects.toHaveProperty('message', '操作过于频繁，请稍后再试');
  });

  it('lookupUser：GET /api/admin/users/{id}，返回 id、username、credits', async () => {
    mockedGet.mockResolvedValueOnce({
      data: { success: true, data: { ...items[0], webhook_url: null } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    await expect(lookupUser(7, signal)).resolves.toEqual({ id: 7, username: 'zhangwei', credits: 30 });

    expect(mockedGet).toHaveBeenCalledWith('/api/admin/users/{id}', { params: { path: { id: '7' } }, signal });
  });

  it('lookupUser：404 返回 null（用户已被删除或地址里的 ID 是手改的）；其它失败抛 ApiError', async () => {
    mockedGet.mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: 'Not Found' },
      response: new Response(null, { status: 404 }),
    } as never);
    await expect(lookupUser(99, signal)).resolves.toBeNull();

    mockedGet.mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: 'internal_error' },
      response: new Response(null, { status: 500 }),
    } as never);
    await expect(lookupUser(99, signal)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('fetchUserApiKey（快速创建会话替用户取 Key）', () => {
  const user = { id: 7, username: 'zhangwei', email: null, role: 'user', status: 'active', credits: 30 };

  it('GET /api/users/{id}，只返回 data.api_key', async () => {
    mockedGet.mockResolvedValueOnce({
      data: { success: true, data: { ...user, webhook_url: null, api_key: 'uk_zhangwei', created_at: '' } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    await expect(fetchUserApiKey(7)).resolves.toBe('uk_zhangwei');

    expect(mockedGet).toHaveBeenCalledWith('/api/users/{id}', { params: { path: { id: '7' } } });
  });

  it('api_key 为 null（这个用户还没有 Key）时返回 null', async () => {
    mockedGet.mockResolvedValueOnce({
      data: { success: true, data: { ...user, webhook_url: null, api_key: null, created_at: '' } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    await expect(fetchUserApiKey(7)).resolves.toBeNull();
  });

  it.each<[number]>([[404], [429], [500]])('%i：抛出带后端文案的 ApiError', async (status) => {
    mockedGet.mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: `失败 ${status}` },
      response: new Response(null, { status }),
    } as never);

    await expect(fetchUserApiKey(7)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('useAdminSessionDetail（实时画面的状态轮询）', () => {
  const SESSION_ID = '6d1f4b8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

  function detail(status: string) {
    return {
      data: {
        success: true,
        data: {
          id: SESSION_ID,
          user_id: 1,
          machine_id: null,
          port: null,
          options: null,
          status,
          start_time: '2026-12-09T10:00:00.000Z',
          end_time: null,
          duration: 0,
          credits_used: 0,
          created_at: '2026-12-09T10:00:00.000Z',
          username: 'admin',
          machine_name: null,
          machine_ip: null,
          machine_proxy_port: null,
          last_activity: null,
          error_message: null,
          screenshot_url: null,
          updated_at: '2026-12-09T10:00:00.000Z',
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never;
  }

  it('GET /api/admin/sessions/{id}，返回 data；缓存键在 [playground] 之下（结束会话后跟着失效）', async () => {
    mockedGet.mockResolvedValueOnce(detail('connected'));
    const { Wrapper, queryClient } = createWrapper();
    const { result } = renderHook(() => useAdminSessionDetail(SESSION_ID, { enabled: true }), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(mockedGet).toHaveBeenCalledWith(
      '/api/admin/sessions/{id}',
      expect.objectContaining({ params: { path: { id: SESSION_ID } } })
    );
    expect(result.current.data?.status).toBe('connected');
    // 缓存键在 [playground] 之下：结束会话后跟着失效
    expect([...adminSessionQueryKey(SESSION_ID)].slice(0, 1)).toEqual(['playground']);
    expect(queryClient.getQueryData(adminSessionQueryKey(SESSION_ID))).toEqual(result.current.data);
  });

  it('enabled 为 false（面板关着）时不请求；打开后才开始查（AC-playground-73）', async () => {
    const { Wrapper } = createWrapper();
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useAdminSessionDetail(SESSION_ID, { enabled }),
      {
        wrapper: Wrapper,
        initialProps: { enabled: false },
      }
    );

    expect(mockedGet).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe('idle');

    mockedGet.mockResolvedValue(detail('connected'));
    rerender({ enabled: true });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedGet).toHaveBeenCalledTimes(1);
  });

  it('进行中每 pollInterval 查一次；状态到终态就不再请求（AC-playground-86）', async () => {
    vi.useFakeTimers();
    try {
      expect(LIVE_POLL_INTERVAL_MS).toBe(10_000);
      mockedGet.mockResolvedValue(detail('connected'));
      const { Wrapper } = createWrapper();
      renderHook(() => useAdminSessionDetail(SESSION_ID, { enabled: true }), { wrapper: Wrapper });

      const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      await advance(0);
      expect(mockedGet).toHaveBeenCalledTimes(1);

      // 20 秒内：再查 1～2 次
      await advance(20_000);
      expect(mockedGet.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(mockedGet.mock.calls.length).toBeLessThanOrEqual(3);

      // 这一次返回已结束：之后不再轮询
      mockedGet.mockResolvedValue(detail('completed'));
      await advance(10_000);
      const settled = mockedGet.mock.calls.length;
      expect(settled).toBeGreaterThan(1);
      await advance(30_000);
      expect(mockedGet).toHaveBeenCalledTimes(settled);
    } finally {
      vi.useRealTimers();
    }
  });

  it('状态查询失败（404）后不再自动轮询', async () => {
    vi.useFakeTimers();
    try {
      mockedGet.mockResolvedValue({
        data: undefined,
        error: { success: false, error: 'Not Found' },
        response: new Response(null, { status: 404 }),
      } as never);
      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useAdminSessionDetail(SESSION_ID, { enabled: true }), { wrapper: Wrapper });

      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));

      expect(mockedGet).toHaveBeenCalledTimes(1);
      expect(result.current.isError).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('useReleaseAdminSessionMutation（实时画面面板里结束会话）', () => {
  const SESSION_ID = '6d1f4b8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

  it('POST /api/admin/sessions/{id}/release（没有请求体）；200 后让 [playground] 和 [sessions] 失效（AC-playground-74）', async () => {
    mockedPost.mockResolvedValueOnce({
      data: { success: true, data: { id: SESSION_ID, status: 'completed', end_time: null } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);
    const { Wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useReleaseAdminSessionMutation(), { wrapper: Wrapper });

    await expect(result.current.mutateAsync(SESSION_ID)).resolves.toEqual({ status: 200, message: '' });

    expect(mockedPost).toHaveBeenCalledWith('/api/admin/sessions/{id}/release', {
      params: { path: { id: SESSION_ID } },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['playground'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sessions'] });
  });

  it.each<[number, string, boolean]>([
    [409, 'session_already_finished', true],
    [404, '会话不存在', false],
    [500, 'internal_error', false],
  ])(
    '%i：不抛异常，返回状态码和后端 error 文案（会话已结束的两种情况才让缓存失效）',
    async (status, message, invalidates) => {
      mockedPost.mockResolvedValueOnce({
        data: undefined,
        error: { success: false, error: message },
        response: new Response(null, { status }),
      } as never);
      const { Wrapper, queryClient } = createWrapper();
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      const { result } = renderHook(() => useReleaseAdminSessionMutation(), { wrapper: Wrapper });

      await expect(result.current.mutateAsync(SESSION_ID)).resolves.toEqual({ status, message });

      if (invalidates) {
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sessions'] });
      } else {
        expect(invalidateSpy).not.toHaveBeenCalled();
      }
    }
  );

  it('网络错误：返回 status 0 和固定的网络说明', async () => {
    mockedPost.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useReleaseAdminSessionMutation(), { wrapper: Wrapper });

    await expect(result.current.mutateAsync(SESSION_ID)).resolves.toEqual({ status: 0, message: NETWORK_ERROR_TEXT });
  });
});
