import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { ApiError } from '@/api/errors';
import {
  useBatchCheckMachineHealth,
  useBatchRestartMachines,
  useCheckMachineHealth,
  useCreateMachine,
  useDeleteMachine,
  useMachineDetail,
  useMachineList,
  useMachineSessions,
  useMarkMachineOffline,
  useRestartMachine,
  useUpdateMachine,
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
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return { wrapper, queryClient, invalidateSpy };
}

describe('machines api hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('useMachineList passes only defined status/search and throws ApiError on failure', async () => {
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: { success: true, data: { items: [], total: 0 } },
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useMachineList({ status: undefined, q: 'gpu', sort: 'hostname', order: 'asc' }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.GET).toHaveBeenCalledWith(
      '/api/admin/machines',
      expect.objectContaining({ params: { query: { search: 'gpu' } } })
    );

    vi.mocked(client.GET).mockResolvedValueOnce({
      error: { success: false, error: '数据库连接失败' },
      response: new Response(null, { status: 500 }),
    } as never);

    const { result: errResult } = renderHook(
      () => useMachineList({ status: 'offline', q: undefined, sort: 'hostname', order: 'asc' }),
      { wrapper }
    );
    await waitFor(() => expect(errResult.current.isError).toBe(true));
    expect(errResult.current.error).toBeInstanceOf(ApiError);
    expect(errResult.current.error?.message).toBe('数据库连接失败');
  });

  it('useMachineDetail and useMachineSessions skip empty id and pass string id + active/50 query', async () => {
    const { wrapper } = createWrapper();
    renderHook(() => useMachineDetail(''), { wrapper });
    renderHook(() => useMachineSessions(''), { wrapper });
    expect(client.GET).not.toHaveBeenCalled();

    vi.mocked(client.GET).mockResolvedValueOnce({
      data: { success: true, data: [] },
      response: new Response(null, { status: 200 }),
    } as never);

    const { result } = renderHook(() => useMachineSessions('fixture-1'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.GET).toHaveBeenCalledWith(
      '/api/machines/{id}/sessions',
      expect.objectContaining({
        params: { path: { id: 'fixture-1' }, query: { status: 'active', limit: '50' } },
      })
    );
  });

  it('queries do not configure refetchInterval', () => {
    const { wrapper, queryClient } = createWrapper();
    vi.mocked(client.GET).mockResolvedValue({
      data: { success: true, data: { items: [], total: 0 } },
      response: new Response(null, { status: 200 }),
    } as never);
    renderHook(() => useMachineList({ status: undefined, q: undefined, sort: 'hostname', order: 'asc' }), { wrapper });
    const queries = queryClient.getQueryCache().getAll();
    for (const q of queries) {
      const interval = q.observers[0]?.options.refetchInterval;
      expect(interval === false || interval === undefined).toBe(true);
    }
  });

  it('mutations preserve string id, send empty object for DELETE, and invalidate expected queryKeys', async () => {
    const { wrapper, invalidateSpy } = createWrapper();

    // create
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: { success: true, data: { id: 'new-1', hostname: 'n1', ip: '192.0.2.20', status: 'offline' } },
      response: new Response(null, { status: 201 }),
    } as never);
    const createHook = renderHook(() => useCreateMachine(), { wrapper });
    await createHook.result.current.mutateAsync({ hostname: 'n1', ip: '192.0.2.20', maxInstances: 10 });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });

    // update
    invalidateSpy.mockClear();
    vi.mocked(client.PUT).mockResolvedValueOnce({
      data: {
        success: true,
        data: { id: 'fixture-1', hostname: 'n1', ip: '192.0.2.20', maxInstances: 10, status: 'offline' },
      },
      response: new Response(null, { status: 200 }),
    } as never);
    const updateHook = renderHook(() => useUpdateMachine(), { wrapper });
    await updateHook.result.current.mutateAsync({
      id: 'fixture-1',
      body: { hostname: 'n1', ip: '192.0.2.20', maxInstances: 10 },
    });
    expect(client.PUT).toHaveBeenCalledWith('/api/admin/machines/{id}', {
      params: { path: { id: 'fixture-1' } },
      body: { hostname: 'n1', ip: '192.0.2.20', maxInstances: 10 },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });

    // delete
    invalidateSpy.mockClear();
    vi.mocked(client.DELETE).mockResolvedValueOnce({
      data: { success: true, id: 'fixture-1' },
      response: new Response(null, { status: 200 }),
    } as never);
    const deleteHook = renderHook(() => useDeleteMachine(), { wrapper });
    await deleteHook.result.current.mutateAsync('fixture-1');
    expect(client.DELETE).toHaveBeenCalledWith('/api/machines/{id}', {
      params: { path: { id: 'fixture-1' } },
      body: {},
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });

    // restart
    invalidateSpy.mockClear();
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: { success: true, id: 'fixture-1' },
      response: new Response(null, { status: 200 }),
    } as never);
    const restartHook = renderHook(() => useRestartMachine(), { wrapper });
    await restartHook.result.current.mutateAsync('fixture-1');
    expect(client.POST).toHaveBeenCalledWith('/api/machines/{id}/restart', {
      params: { path: { id: 'fixture-1' } },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });

    // offline
    invalidateSpy.mockClear();
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: { success: true, data: { id: 'fixture-1', status: 'offline' } },
      response: new Response(null, { status: 200 }),
    } as never);
    const offlineHook = renderHook(() => useMarkMachineOffline(), { wrapper });
    await offlineHook.result.current.mutateAsync('fixture-1');
    expect(client.POST).toHaveBeenCalledWith('/api/machines/{id}/offline', {
      params: { path: { id: 'fixture-1' } },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });

    // batch restart
    invalidateSpy.mockClear();
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: { success: true, message: 'ok', data: { restarted: ['fixture-1'], failed: [] } },
      response: new Response(null, { status: 200 }),
    } as never);
    const batchRestartHook = renderHook(() => useBatchRestartMachines(), { wrapper });
    await batchRestartHook.result.current.mutateAsync(['fixture-1']);
    expect(client.POST).toHaveBeenCalledWith('/api/admin/machines/batch-restart', {
      body: { machineIds: ['fixture-1'] },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });

    // single health check: invalidates machines ONLY, NOT dashboard
    invalidateSpy.mockClear();
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: {
        success: true,
        data: { machineId: 'fixture-1', status: 'healthy', grpcConnected: true, checkedAt: '2026-12-07T10:00:00.000Z' },
      },
      response: new Response(null, { status: 200 }),
    } as never);
    const healthHook = renderHook(() => useCheckMachineHealth(), { wrapper });
    await healthHook.result.current.mutateAsync('fixture-1');
    expect(client.POST).toHaveBeenCalledWith('/api/admin/machines/{id}/health-check', {
      params: { path: { id: 'fixture-1' } },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['dashboard'] });

    // batch health check: invalidates machines ONLY, NOT dashboard
    invalidateSpy.mockClear();
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: {
        success: true,
        data: { total: 1, healthy: 1, unhealthy: 0, results: [{ machineId: 'fixture-1', status: 'healthy' }] },
      },
      response: new Response(null, { status: 200 }),
    } as never);
    const batchHealthHook = renderHook(() => useBatchCheckMachineHealth(), { wrapper });
    await batchHealthHook.result.current.mutateAsync(['fixture-1']);
    expect(client.POST).toHaveBeenCalledWith('/api/admin/machines/health-check/batch', {
      body: { machineIds: ['fixture-1'] },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['dashboard'] });
  });
});
