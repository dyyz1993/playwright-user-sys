import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { ApiError } from '@/api/errors';
import {
  useCleanupExpiredStorageMutation,
  useCleanupStorageMutation,
  useStorageSystemStats,
  useStorageUserList,
} from '../api';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
}));

const mockedGet = vi.mocked(client.GET);
const mockedPost = vi.mocked(client.POST);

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

describe('storage api hooks', () => {
  it('useStorageSystemStats 请求系统存储统计并在失败时抛出 ApiError', async () => {
    mockedGet.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          totalUsers: 5,
          totalStorageSize: 1000,
          uploadsSize: 100,
          screenshotsSize: 200,
          tempSize: 300,
          userStorageSize: 400,
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useStorageSystemStats(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.totalUsers).toBe(5);
    expect(mockedGet).toHaveBeenCalledWith('/api/admin/storage/system-stats', expect.any(Object));

    mockedGet.mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: '统计失败' },
      response: new Response(null, { status: 500 }),
    } as never);

    const { Wrapper: Wrapper2 } = createWrapper();
    const { result: errResult } = renderHook(() => useStorageSystemStats(), { wrapper: Wrapper2 });
    await waitFor(() => expect(errResult.current.isError).toBe(true));
    expect(errResult.current.error).toBeInstanceOf(ApiError);
    expect(errResult.current.error?.message).toBe('统计失败');
  });

  it('useStorageUserList 透传分页、搜索和排序参数', async () => {
    mockedGet.mockResolvedValueOnce({
      data: {
        success: true,
        data: { users: [], total: 0, page: 2, limit: 50 },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(
      () =>
        useStorageUserList({
          page: 2,
          pageSize: 50,
          q: 'alice',
          sort: 'sharedSize',
          order: 'asc',
        }),
      { wrapper: Wrapper }
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedGet).toHaveBeenCalledWith(
      '/api/admin/storage/stats',
      expect.objectContaining({
        params: {
          query: {
            page: 2,
            limit: 50,
            search: 'alice',
            sortBy: 'sharedSize',
            sortOrder: 'asc',
          },
        },
      })
    );
  });

  it('useCleanupStorageMutation 与 useCleanupExpiredStorageMutation 成功后使 storage 缓存失效', async () => {
    mockedPost.mockResolvedValueOnce({
      data: {
        success: true,
        data: { cleanedUsers: 1, freedSpace: 1024, details: [{ userId: 9, username: 'carol', freedSpace: 1024 }] },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { Wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useCleanupStorageMutation(), { wrapper: Wrapper });

    const res = await result.current.mutateAsync({ userIds: [9], type: 'sessions' });
    expect(res.cleanedUsers).toBe(1);
    expect(mockedPost).toHaveBeenCalledWith('/api/admin/storage/cleanup', {
      body: { userIds: [9], type: 'sessions' },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['storage'] });

    mockedPost.mockResolvedValueOnce({
      data: {
        success: true,
        data: { deletedCount: 2, freedSpace: 2048 },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { result: expiredResult } = renderHook(() => useCleanupExpiredStorageMutation(), { wrapper: Wrapper });
    const expiredRes = await expiredResult.current.mutateAsync({ days: 7 });
    expect(expiredRes.deletedCount).toBe(2);
    expect(mockedPost).toHaveBeenCalledWith('/api/admin/storage/cleanup-all', {
      body: { days: 7 },
    });
  });
});
