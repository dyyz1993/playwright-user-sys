import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { paths } from '../schema';
import { client } from '../client';
import { useCurrentUser, useLogout, useRuntimeConfig, type CurrentUser } from '../queries';

vi.mock('../client', () => ({
  client: {
    GET: vi.fn(),
    DELETE: vi.fn(),
  },
}));

/** 与 queries.ts 内部同一个类型表达式：接口文档里 /api/auth/me 的用户对象 */
type MeUser = paths['/api/auth/me']['get']['responses'][200]['content']['application/json']['data']['user'];

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    queryClient,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  };
}

describe('api/queries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('CurrentUser 类型就是接口响应类型，且里面没有 api_key（F-13 起后端不再下发，前端也不再剥字段）', async () => {
    // 类型层守门：CurrentUser 必须和 /api/auth/me 的用户类型完全一致，且里面没有 api_key。
    // 后端文档若恢复下发 api_key（MeUser 多出字段）而前端忘了处理，这条在 typecheck 就红
    expectTypeOf<CurrentUser>().toEqualTypeOf<MeUser>();
    expectTypeOf<'api_key' extends keyof CurrentUser ? true : false>().toEqualTypeOf<false>();

    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          user: {
            id: 1,
            username: 'admin',
            email: 'admin@example.com',
            role: 'admin',
            status: 'active',
            credits: 1000,
            created_at: '2026-01-01T00:00:00Z',
          },
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useCurrentUser(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toMatchObject({ id: 1, username: 'admin', role: 'admin' });
    expect('api_key' in (result.current.data ?? {})).toBe(false);
  });

  it('useRuntimeConfig fetches /api/config', async () => {
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          adminUiBasePath: '/console/',
          version: '1.0.0',
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useRuntimeConfig(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toMatchObject({ version: '1.0.0' });
  });

  it('useLogout calls DELETE /api/auth/session and clears the whole query cache on success', async () => {
    vi.mocked(client.DELETE).mockResolvedValueOnce({
      data: { success: true, data: null },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { queryClient, wrapper } = createWrapper();
    // 规格（06 §5.3.1、A1.4）：登出成功后 queryClient.clear()，不残留上一个账号的任何数据
    queryClient.setQueryData(['auth', 'me'], { id: 1, username: 'admin', role: 'admin' });
    queryClient.setQueryData(['users', 'list'], [{ id: 2, username: 'someone-else' }]);

    const { result } = renderHook(() => useLogout(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync();
    });

    expect(client.DELETE).toHaveBeenCalledWith('/api/auth/session');
    // 94229a6（清缓存被移到调用方、最终没做）上这两条断言红
    expect(queryClient.getQueryData(['auth', 'me'])).toBeUndefined();
    expect(queryClient.getQueryData(['users', 'list'])).toBeUndefined();
  });

  it('useLogout clears the cache even when the request fails (A1.4: treat as logged out)', async () => {
    vi.mocked(client.DELETE).mockResolvedValueOnce({
      data: null,
      error: { error: '服务内部错误' },
      response: new Response(null, { status: 500 }),
    } as never);

    const { queryClient, wrapper } = createWrapper();
    queryClient.setQueryData(['auth', 'me'], { id: 1, username: 'admin', role: 'admin' });

    const { result } = renderHook(() => useLogout(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync().catch(() => undefined);
    });

    expect(client.DELETE).toHaveBeenCalledWith('/api/auth/session');
    expect(queryClient.getQueryData(['auth', 'me'])).toBeUndefined();
  });
});
