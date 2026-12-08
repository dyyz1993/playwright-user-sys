import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import {
  lookupUser,
  searchUsers,
  useDashboardMachines,
  useDashboardStats,
  useMachineHealthCheck,
  useQuickCreateUser,
  useQuickRecharge,
  useRecentSessions,
  useRestartMachine,
} from '../api';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
}));

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe('dashboard api hooks', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    // reset 而不是 clear：上一条用例没消耗完的 mockResolvedValueOnce 不能泄漏到下一条
    vi.resetAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  afterEach(() => {
    queryClient.clear();
    vi.useRealTimers();
  });

  it('统计查询按两档间隔真实轮询，失败后停、重试后恢复；最近会话和机器列表全程不轮询', async () => {
    vi.useFakeTimers();
    const statsResponse = (activeSessions: number) => ({
      data: {
        success: true,
        data: {
          activeSessions,
          totalSessions: 5,
          onlineMachines: 1,
          totalMachines: 2,
          totalUsers: 10,
          activeUsers: 4,
          newUsers: 1,
          usedCredits: 100,
          totalCredits: 1000,
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    });
    const emptyList = {
      data: { success: true, data: { items: [], total: 0 } },
      error: undefined,
      response: new Response(null, { status: 200 }),
    };
    const serverError = {
      data: undefined,
      error: { success: false, error: '服务异常' },
      response: new Response(null, { status: 500 }),
    };

    // 按路径分发模拟响应，避免三个首屏并发请求抢队列
    const statsQueue: unknown[] = [statsResponse(2), statsResponse(3), statsResponse(0), serverError];
    // client.GET 是重载函数，mock.calls 的元素类型推不出来，请求路径在实现里自己记
    const requestedPaths: string[] = [];
    vi.mocked(client.GET).mockImplementation((async (path: string) => {
      requestedPaths.push(path);
      if (path === '/api/admin/dashboard/stats') {
        const next = statsQueue.shift();
        if (!next) throw new Error('unexpected stats call');
        return next;
      }
      return emptyList;
    }) as never);

    const { result, unmount } = renderHook(
      () => {
        const stats = useDashboardStats();
        useRecentSessions();
        useDashboardMachines();
        // 与 DashboardPage 一致读取 data / error / status，让 TanStack Query 的 tracked props 订阅错误切换
        return {
          activeSessions: stats.data?.activeSessions,
          error: stats.error,
          status: stats.status,
          refetch: stats.refetch,
        };
      },
      { wrapper: createWrapper(queryClient) }
    );
    const callsTo = (path: string) => requestedPaths.filter((requestPath) => requestPath === path).length;
    const advance = async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(1);
      });
    };

    await advance(0);
    expect(result.current.activeSessions).toBe(2);
    expect(callsTo('/api/admin/dashboard/stats')).toBe(1);
    expect(callsTo('/api/admin/sessions')).toBe(1);
    expect(callsTo('/api/admin/machines')).toBe(1);

    // 有进行中的会话：15 秒一档
    await advance(14_000);
    expect(callsTo('/api/admin/dashboard/stats')).toBe(1);
    await advance(1_000);
    expect(callsTo('/api/admin/dashboard/stats')).toBe(2);
    expect(result.current.activeSessions).toBe(3);

    // 再过 15 秒请求一次，这次结果里没有进行中的会话 → 之后 59 秒内不再请求，满 60 秒请求一次
    await advance(15_000);
    expect(callsTo('/api/admin/dashboard/stats')).toBe(3);
    expect(result.current.activeSessions).toBe(0);
    await advance(58_000);
    expect(callsTo('/api/admin/dashboard/stats')).toBe(3);
    await advance(2_000);
    expect(callsTo('/api/admin/dashboard/stats')).toBe(4);
    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.status).toBe('error');

    // 失败就停：之后两分钟内没有任何统计请求
    await advance(120_000);
    expect(callsTo('/api/admin/dashboard/stats')).toBe(4);

    // 点「重试」成功后恢复 15 秒一档
    statsQueue.push(statsResponse(2), statsResponse(2));
    await act(async () => {
      await result.current.refetch();
    });
    await advance(0);
    expect(result.current.activeSessions).toBe(2);
    expect(result.current.error).toBeNull();
    await advance(14_000);
    expect(callsTo('/api/admin/dashboard/stats')).toBe(5);
    await advance(1_000);
    expect(callsTo('/api/admin/dashboard/stats')).toBe(6);

    // 全程只有统计在轮询
    expect(callsTo('/api/admin/sessions')).toBe(1);
    expect(callsTo('/api/admin/machines')).toBe(1);
    unmount();
  });

  it('useDashboardStats 走两档轮询间隔并在失败后停止轮询', async () => {
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          activeSessions: 2,
          totalSessions: 5,
          onlineMachines: 1,
          totalMachines: 2,
          totalUsers: 10,
          activeUsers: 4,
          newUsers: 1,
          usedCredits: 100,
          totalCredits: 1000,
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { result } = renderHook(() => useDashboardStats(), { wrapper: createWrapper(queryClient) });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(client.GET).toHaveBeenCalledWith(
      '/api/admin/dashboard/stats',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );

    const query = queryClient.getQueryCache().find({ queryKey: ['dashboard', 'stats'] });
    expect(query).toBeDefined();
    const observer = query?.observers[0];
    const refetchInterval = observer?.options.refetchInterval;
    expect(typeof refetchInterval).toBe('function');
    expect(observer?.options.refetchIntervalInBackground).toBe(false);

    if (typeof refetchInterval === 'function' && query) {
      expect(refetchInterval(query)).toBe(15_000);
      query.setData({ ...(query.state.data as object), activeSessions: 0 } as never);
      expect(refetchInterval(query)).toBe(60_000);
      query.setState({ status: 'error', error: new Error('boom') });
      expect(refetchInterval(query)).toBe(false);
    }
  });

  it('useRecentSessions 和 useDashboardMachines 使用固定参数且不带轮询', async () => {
    vi.mocked(client.GET)
      .mockResolvedValueOnce({
        data: { success: true, data: { items: [], total: 0, page: 1, limit: 10, totalPages: 0 } },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: { success: true, data: { items: [], total: 0 } },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never);

    const wrapper = createWrapper(queryClient);
    const sessionsHook = renderHook(() => useRecentSessions(), { wrapper });
    const machinesHook = renderHook(() => useDashboardMachines(), { wrapper });

    await waitFor(() => expect(sessionsHook.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(machinesHook.result.current.isSuccess).toBe(true));

    expect(client.GET).toHaveBeenCalledWith(
      '/api/admin/sessions',
      expect.objectContaining({
        params: { query: { page: 1, limit: 10, sort: 'created_at', order: 'desc' } },
      })
    );
    expect(client.GET).toHaveBeenCalledWith('/api/admin/machines', expect.any(Object));

    const sessionsQuery = queryClient.getQueryCache().find({ queryKey: ['dashboard', 'recent-sessions'] });
    const machinesQuery = queryClient.getQueryCache().find({ queryKey: ['dashboard', 'machines'] });
    expect(sessionsQuery?.observers[0]?.options.refetchInterval).toBeUndefined();
    expect(machinesQuery?.observers[0]?.options.refetchInterval).toBeUndefined();
  });

  it('searchUsers 与 lookupUser 正确拼参并返回 UserOption 列表', async () => {
    vi.mocked(client.GET)
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: { items: [{ id: 1, username: 'alice', credits: 120 }], total: 1, page: 1, limit: 20, totalPages: 1 },
        },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: { items: [{ id: 2, username: 'bob', credits: 50 }], total: 1, page: 1, limit: 20, totalPages: 1 },
        },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: { success: true, data: { id: 2, username: 'bob', credits: 50 } },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never);

    const controller = new AbortController();
    const list1 = await searchUsers('', controller.signal);
    expect(list1).toEqual([{ id: 1, username: 'alice', credits: 120 }]);
    expect(client.GET).toHaveBeenNthCalledWith(
      1,
      '/api/admin/users',
      expect.objectContaining({ params: { query: { page: '1', limit: '20' } } })
    );

    const list2 = await searchUsers('  bob  ', controller.signal);
    expect(list2).toEqual([{ id: 2, username: 'bob', credits: 50 }]);
    expect(client.GET).toHaveBeenNthCalledWith(
      2,
      '/api/admin/users',
      expect.objectContaining({ params: { query: { page: '1', limit: '20', search: 'bob' } } })
    );

    const user = await lookupUser(2, controller.signal);
    expect(user).toEqual({ id: 2, username: 'bob', credits: 50 });
  });

  it('写操作成功后按约定失效对应 QueryKey', async () => {
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    vi.mocked(client.POST)
      .mockResolvedValueOnce({
        data: {
          success: true,
          message: 'ok',
          data: { id: 9, username: 'neo', email: null, role: 'user', status: 'active', credits: 0, api_key: 'k_123' },
        },
        error: undefined,
        response: new Response(null, { status: 201 }),
      } as never)
      .mockResolvedValueOnce({
        data: { success: true, message: 'ok', data: { id: 9, username: 'neo', credits: 200 } },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: { success: true, message: 'ok', id: 'm-1' },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: { machineId: 'm-1', status: 'healthy', grpcConnected: true, responseTime: 18, checkedAt: '' },
        },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never);

    const wrapper = createWrapper(queryClient);
    const createHook = renderHook(() => useQuickCreateUser(), { wrapper });
    await createHook.result.current.mutateAsync({ username: 'neo', password: 'Password1', role: 'user', credits: 0 });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['users'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });

    invalidateSpy.mockClear();
    const rechargeHook = renderHook(() => useQuickRecharge(), { wrapper });
    await rechargeHook.result.current.mutateAsync({ userId: 9, body: { amount: 200 } });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['users'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['credits'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['auth', 'me'] });

    invalidateSpy.mockClear();
    const restartHook = renderHook(() => useRestartMachine(), { wrapper });
    await restartHook.result.current.mutateAsync('m-1');
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });

    invalidateSpy.mockClear();
    const healthHook = renderHook(() => useMachineHealthCheck(), { wrapper });
    await healthHook.result.current.mutateAsync('m-1');
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
  });
});
