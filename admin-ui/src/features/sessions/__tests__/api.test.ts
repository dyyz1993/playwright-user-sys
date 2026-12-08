import type * as ReactQueryModule from '@tanstack/react-query';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { ApiError } from '@/api/errors';
import {
  lookupUser,
  searchUsers,
  useBatchReleaseSessions,
  useMachineOptions,
  useRefreshSessionStatus,
  useReleaseSession,
  useSessionDetail,
  useSessionList,
  useSessionStats,
} from '../api';
import { sessionListParamsSchema } from '../schemas';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
}));

vi.mock('@tanstack/react-query', async () => {
  const actual = await vi.importActual<typeof ReactQueryModule>('@tanstack/react-query');
  return {
    ...actual,
    useQuery: vi.fn(actual.useQuery),
  };
});

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return { queryClient, wrapper };
}

describe('sessions api', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('useSessionList calls GET /api/admin/sessions without search/machineId when omitted and throws ApiError on error', async () => {
    const params = sessionListParamsSchema.parse({});
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: { items: [], total: 0, page: 1, limit: 20, totalPages: 0 },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useSessionList(params, false), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.GET).toHaveBeenCalledWith(
      '/api/admin/sessions',
      expect.objectContaining({
        params: { query: { page: 1, limit: 20, sort: 'created_at', order: 'desc' } },
      })
    );

    vi.mocked(client.GET).mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: '查询失败' },
      response: new Response(null, { status: 500 }),
    } as never);

    const { wrapper: wrapper2 } = createWrapper();
    const { result: result2 } = renderHook(() => useSessionList(params, false), { wrapper: wrapper2 });
    await waitFor(() => expect(result2.current.isError).toBe(true));
    expect(result2.current.error).toBeInstanceOf(ApiError);
    expect(result2.current.error?.message).toBe('查询失败');
  });

  it('useSessionStats only forwards date params', async () => {
    const params = sessionListParamsSchema.parse({
      status: 'active',
      userId: '42',
      q: 'abc',
      machine: 'machine-1',
      dateRange: 'today',
    });
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          total: 10,
          active: 2,
          ended: 7,
          error: 1,
          totalCreditsUsed: 100,
          totalDuration: 3600,
          avgDuration: 360,
          byUser: [],
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useSessionStats(params, false), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(client.GET).toHaveBeenCalledWith(
      '/api/admin/sessions/stats',
      expect.objectContaining({
        params: { query: { dateRange: 'today' } },
      })
    );
  });

  it('useSessionDetail does not request when id is empty', async () => {
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useSessionDetail(''), { wrapper });
    expect(result.current.fetchStatus).toBe('idle');
    expect(client.GET).not.toHaveBeenCalled();
  });

  it('useMachineOptions requests /api/admin/machines and returns only id and hostname', async () => {
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          items: [
            {
              id: 'm-1',
              hostname: 'gpu-node-01',
              ip: '192.0.2.10',
              grpcPort: 50051,
              proxyPort: 3000,
              cpuUsage: 10,
              memoryUsage: 20,
              diskUsage: 30,
              instanceCount: 1,
              maxInstances: 10,
              status: 'online',
              lastSeen: null,
              activeSessions: 1,
              healthStatus: 'healthy',
            },
          ],
          total: 1,
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useMachineOptions(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(client.GET).toHaveBeenCalledWith('/api/admin/machines', expect.any(Object));
    expect(result.current.data).toEqual([{ id: 'm-1', hostname: 'gpu-node-01' }]);
  });

  it('passes pollInterval as refetchInterval without refetchIntervalInBackground and sets placeholderData on list (AC-sessions-34)', () => {
    const params = sessionListParamsSchema.parse({});
    vi.mocked(client.GET).mockResolvedValue({
      data: { success: true, data: { items: [], total: 0, page: 1, limit: 20, totalPages: 0 } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    for (const pollInterval of [15_000, 60_000, false] as const) {
      vi.mocked(useQuery).mockClear();
      renderHook(
        () => {
          useSessionStats(params, pollInterval);
          useSessionList(params, pollInterval);
        },
        { wrapper }
      );
      const calls = vi.mocked(useQuery).mock.calls;
      expect(calls).toHaveLength(2);
      const statsOpts = calls[0][0];
      const listOpts = calls[1][0];
      expect(statsOpts.refetchInterval).toBe(pollInterval);
      expect(statsOpts.refetchIntervalInBackground).not.toBe(true);
      expect(listOpts.refetchInterval).toBe(pollInterval);
      expect(listOpts.refetchIntervalInBackground).not.toBe(true);
      expect(listOpts.placeholderData).toBeDefined();
    }
  });

  it('useReleaseSession invalidates sessions, dashboard, users, and credits on success', async () => {
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: { success: true, data: { id: 'sess-1', status: 'disconnected', end_time: null } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { queryClient, wrapper } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useReleaseSession(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync('sess-1');
    });

    expect(client.POST).toHaveBeenCalledWith('/api/admin/sessions/{id}/release', {
      params: { path: { id: 'sess-1' } },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sessions'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['users'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['credits'] });
  });

  it('useBatchReleaseSessions posts sessionIds and invalidates cross-domain keys', async () => {
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: { success: true, message: 'ok', data: { released: ['s1', 's2'], failed: [] } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { queryClient, wrapper } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useBatchReleaseSessions(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(['s1', 's2']);
    });

    expect(client.POST).toHaveBeenCalledWith('/api/admin/sessions/batch-release', {
      body: { sessionIds: ['s1', 's2'] },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sessions'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['users'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['credits'] });
  });

  it('useRefreshSessionStatus only invalidates sessions', async () => {
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: { success: true, data: { updated: 1, sessions: [{ id: 's1', status: 'connected' }] } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { queryClient, wrapper } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useRefreshSessionStatus(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(['s1']);
    });

    expect(client.POST).toHaveBeenCalledWith('/api/admin/sessions/refresh-status', {
      body: { sessionIds: ['s1'] },
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sessions'] });
  });

  it('searchUsers & lookupUser pass signal, filter search param, shape UserOption, and handle 404', async () => {
    const controller = new AbortController();

    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          items: [
            {
              id: 1,
              username: 'alice',
              email: 'a@example.com',
              role: 'user',
              status: 'active',
              credits: 120,
              created_at: '',
              has_api_key: true,
            },
          ],
          total: 1,
          page: 1,
          limit: 20,
          totalPages: 1,
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const emptyRes = await searchUsers('', controller.signal);
    expect(client.GET).toHaveBeenCalledWith('/api/admin/users', {
      params: { query: { page: '1', limit: '20', sort: 'username', order: 'asc' } },
      signal: controller.signal,
    });
    expect(emptyRes).toEqual([{ id: 1, username: 'alice', credits: 120 }]);

    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          items: [
            {
              id: 2,
              username: 'li-na',
              email: null,
              role: 'user',
              status: 'active',
              credits: 50,
              created_at: '',
              has_api_key: false,
            },
          ],
          total: 1,
          page: 1,
          limit: 20,
          totalPages: 1,
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const searchRes = await searchUsers(' li ', controller.signal);
    expect(client.GET).toHaveBeenCalledWith('/api/admin/users', {
      params: { query: { page: '1', limit: '20', sort: 'username', order: 'asc', search: 'li' } },
      signal: controller.signal,
    });
    expect(searchRes).toEqual([{ id: 2, username: 'li-na', credits: 50 }]);

    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          id: 42,
          username: 'zhangsan',
          email: null,
          role: 'user',
          status: 'active',
          credits: 999,
          webhook_url: null,
          created_at: '',
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);
    const found = await lookupUser(42, controller.signal);
    expect(client.GET).toHaveBeenCalledWith('/api/admin/users/{id}', {
      params: { path: { id: '42' } },
      signal: controller.signal,
    });
    expect(found).toEqual({ id: 42, username: 'zhangsan', credits: 999 });

    vi.mocked(client.GET).mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: '用户不存在' },
      response: new Response(null, { status: 404 }),
    } as never);
    expect(await lookupUser(999, controller.signal)).toBeNull();

    vi.mocked(client.GET).mockResolvedValueOnce({
      data: undefined,
      error: { success: false, error: '内部错误' },
      response: new Response(null, { status: 500 }),
    } as never);
    await expect(lookupUser(999, controller.signal)).rejects.toThrow(ApiError);
  });
});
