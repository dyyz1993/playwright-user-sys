import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import {
  buildUsersExportUrl,
  useBatchCreateUsers,
  useBatchDeleteUsers,
  useBatchRechargeUsers,
  useCreateUser,
  useDeleteUser,
  useRechargeUser,
  useResetUserApiKey,
  useRevealUserApiKey,
  useUpdateUser,
  useUserDetail,
  useUserList,
  useUserLogList,
  useUserSessionList,
  useUserSessionStats,
} from '../api';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
    DELETE: vi.fn(),
  },
}));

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

describe('users api hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('useUserList / useUserDetail / useUserSessionStats / useUserSessionList / useUserLogList 正确调用 client.GET', async () => {
    const mockGet = vi.mocked(client.GET);
    mockGet.mockResolvedValue({
      data: { success: true, data: { items: [], total: 0, page: 1, limit: 20, totalPages: 0 } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    const listHook = renderHook(
      () =>
        useUserList({
          page: 1,
          pageSize: 20,
          q: 'alice',
          role: 'user',
          status: 'active',
          sort: 'created_at',
          order: 'desc',
        }),
      { wrapper }
    );
    await waitFor(() => expect(listHook.result.current.isSuccess).toBe(true));
    expect(mockGet).toHaveBeenCalledWith(
      '/api/admin/users',
      expect.objectContaining({
        params: {
          query: {
            page: '1',
            limit: '20',
            sort: 'created_at',
            order: 'desc',
            search: 'alice',
            role: 'user',
            status: 'active',
          },
        },
      })
    );

    const detailHook = renderHook(() => useUserDetail(5), { wrapper });
    await waitFor(() => expect(detailHook.result.current.isSuccess).toBe(true));
    expect(mockGet).toHaveBeenCalledWith(
      '/api/admin/users/{id}',
      expect.objectContaining({ params: { path: { id: '5' } } })
    );

    const statsHook = renderHook(() => useUserSessionStats(5), { wrapper });
    await waitFor(() => expect(statsHook.result.current.isSuccess).toBe(true));
    expect(mockGet).toHaveBeenCalledWith(
      '/api/admin/users/{id}/session-stats',
      expect.objectContaining({ params: { path: { id: '5' } } })
    );

    const sessionsHook = renderHook(() => useUserSessionList(5, 2), { wrapper });
    await waitFor(() => expect(sessionsHook.result.current.isSuccess).toBe(true));
    expect(mockGet).toHaveBeenCalledWith(
      '/api/admin/users/{id}/sessions',
      expect.objectContaining({ params: { path: { id: '5' }, query: { page: 2, limit: 5 } } })
    );

    const logsHook = renderHook(() => useUserLogList(5, 1, true), { wrapper });
    await waitFor(() => expect(logsHook.result.current.isSuccess).toBe(true));
    expect(mockGet).toHaveBeenCalledWith(
      '/api/admin/users/{id}/logs',
      expect.objectContaining({ params: { path: { id: '5' }, query: { page: 1, limit: 10 } } })
    );
  });

  it('写操作 hooks 与按需取 Key 正确调用接口并触发缓存失效', async () => {
    const mockGet = vi.mocked(client.GET);
    const mockPost = vi.mocked(client.POST);
    const mockPut = vi.mocked(client.PUT);
    const mockDelete = vi.mocked(client.DELETE);

    mockGet.mockResolvedValue({
      data: { success: true, data: { api_key: 'sk-single-user' } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);
    mockPost.mockResolvedValue({
      data: {
        success: true,
        data: { id: 10, username: 'u1', credits: 200, api_key: 'sk-new', recharged: [1], deleted: [1], failed: [] },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);
    mockPut.mockResolvedValue({
      data: { success: true, data: { id: 10 } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);
    mockDelete.mockResolvedValue({
      data: { success: true, message: 'ok' },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const reveal = renderHook(() => useRevealUserApiKey(), { wrapper });
    expect(await reveal.result.current.mutateAsync(10)).toBe('sk-single-user');

    const create = renderHook(() => useCreateUser(), { wrapper });
    await create.result.current.mutateAsync({ username: 'u1', password: 'Password123', role: 'user', credits: 0 });
    expect(mockPost).toHaveBeenCalledWith('/api/admin/users', expect.anything());

    const update = renderHook(() => useUpdateUser(), { wrapper });
    await update.result.current.mutateAsync({ id: 10, body: { email: '' } });
    expect(mockPut).toHaveBeenCalledWith('/api/admin/users/{id}', {
      params: { path: { id: '10' } },
      body: { email: '' },
    });

    const del = renderHook(() => useDeleteUser(), { wrapper });
    await del.result.current.mutateAsync(10);
    expect(mockDelete).toHaveBeenCalledWith('/api/admin/users/{id}', { params: { path: { id: '10' } } });

    const recharge = renderHook(() => useRechargeUser(), { wrapper });
    await recharge.result.current.mutateAsync({ id: 10, body: { amount: 100 } });

    const batchRecharge = renderHook(() => useBatchRechargeUsers(), { wrapper });
    await batchRecharge.result.current.mutateAsync({ userIds: [1], credits: 100 });

    const batchDel = renderHook(() => useBatchDeleteUsers(), { wrapper });
    await batchDel.result.current.mutateAsync({ userIds: [1] });

    const resetKey = renderHook(() => useResetUserApiKey(), { wrapper });
    await resetKey.result.current.mutateAsync(10);

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['users'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['credits'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['auth', 'me'] });
    expect(buildUsersExportUrl({ q: 'x' })).toBe('/api/admin/users/export?search=x');
  });

  it('useBatchCreateUsers 串行执行：409 继续下一个，429 立即停止，signal 中止时不发下一个但等待在途完成', async () => {
    const mockPost = vi.mocked(client.POST);
    const { wrapper } = createWrapper();
    const hook = renderHook(() => useBatchCreateUsers(), { wrapper });

    // 场景 1：第 2 个 409 继续创建第 3 个
    mockPost
      .mockResolvedValueOnce({
        data: { success: true, data: { id: 1, username: 'u-01', api_key: 'sk-1' } },
        error: undefined,
        response: new Response(null, { status: 201 }),
      } as never)
      .mockResolvedValueOnce({
        data: undefined,
        error: { success: false, error: '用户名已存在' },
        response: new Response(null, { status: 409 }),
      } as never)
      .mockResolvedValueOnce({
        data: { success: true, data: { id: 3, username: 'u-03', api_key: 'sk-3' } },
        error: undefined,
        response: new Response(null, { status: 201 }),
      } as never);

    const progressCalls: string[] = [];
    const res1 = await hook.result.current.mutateAsync({
      bodies: [
        { username: 'u-01', password: 'Password1', role: 'user', credits: 0 },
        { username: 'u-02', password: 'Password2', role: 'user', credits: 0 },
        { username: 'u-03', password: 'Password3', role: 'user', credits: 0 },
      ],
      onProgress: (row) => progressCalls.push(`${row.username}:${row.ok}`),
    });
    expect(res1.rateLimited).toBe(false);
    expect(res1.stopped).toBe(false);
    expect(res1.rows).toHaveLength(3);
    expect(res1.rows[1]).toEqual({ username: 'u-02', ok: false, error: '用户名已存在' });
    expect(progressCalls).toEqual(['u-01:true', 'u-02:false', 'u-03:true']);

    // 场景 2：第 2 个 429 立即停止，不发第 3 个
    mockPost.mockReset();
    mockPost
      .mockResolvedValueOnce({
        data: { success: true, data: { id: 1, username: 'r-01', api_key: 'sk-1' } },
        error: undefined,
        response: new Response(null, { status: 201 }),
      } as never)
      .mockResolvedValueOnce({
        data: undefined,
        error: { success: false, error: 'Too Many Requests' },
        response: new Response(null, { status: 429 }),
      } as never);

    const res2 = await hook.result.current.mutateAsync({
      bodies: [
        { username: 'r-01', password: 'Password1', role: 'user', credits: 0 },
        { username: 'r-02', password: 'Password2', role: 'user', credits: 0 },
        { username: 'r-03', password: 'Password3', role: 'user', credits: 0 },
      ],
    });
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(res2.rateLimited).toBe(true);
    expect(res2.stopped).toBe(true);
    expect(res2.rows).toHaveLength(2);
    expect(res2.rows[1]?.error).toBe('操作过于频繁');

    // 场景 3：第 1 个在途期间 abort，等待第 1 个返回计入结果，第 2/3 个不发
    mockPost.mockReset();
    const controller = new AbortController();
    mockPost.mockImplementationOnce(async () => {
      controller.abort();
      return {
        data: { success: true, data: { id: 1, username: 's-01', api_key: 'sk-1' } },
        error: undefined,
        response: new Response(null, { status: 201 }),
      } as never;
    });

    const res3 = await hook.result.current.mutateAsync({
      bodies: [
        { username: 's-01', password: 'Password1', role: 'user', credits: 0 },
        { username: 's-02', password: 'Password2', role: 'user', credits: 0 },
        { username: 's-03', password: 'Password3', role: 'user', credits: 0 },
      ],
      signal: controller.signal,
    });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(res3.stopped).toBe(true);
    expect(res3.rateLimited).toBe(false);
    expect(res3.rows).toHaveLength(1);
  });
});
