import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import {
  useCloudOverview,
  useCloudPricing,
  useCloudReconciliation,
  useCloudUsageList,
  useUpdateCloudPricing,
  useUpsertCloudReconciliation,
} from '../api';
import { cloudPageParamsSchema } from '../schemas';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
  },
}));

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

const okResponse = new Response(null, { status: 200 });

const overviewPayload = {
  data: {
    success: true,
    data: {
      summary: {
        sessions: 3,
        totalSeconds: 120,
        estimatedCost: 0.02,
        freeQuotaSeconds: 60,
        chargedCost: 0.01,
        activeSessions: 1,
      },
      daily: [],
      byProviderKind: [],
      byAccount: [],
      byTier: [],
      byEndReason: [],
    },
  },
  error: undefined,
  response: okResponse,
};

const pricingPayload = {
  data: { success: true, data: { items: [] } },
  error: undefined,
  response: okResponse,
};

const reconciliationPayload = {
  data: { success: true, data: { items: [] } },
  error: undefined,
  response: okResponse,
};

describe('cloud api hooks', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.resetAllMocks();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    vi.mocked(client.GET).mockImplementation((async () => overviewPayload) as never);
  });

  afterEach(() => {
    queryClient.clear();
  });

  it('总览按 from / to 透传请求参数', async () => {
    const { result } = renderHook(() => useCloudOverview({ from: '2026-12-01', to: '2026-12-10' }), {
      wrapper: createWrapper(queryClient),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(vi.mocked(client.GET)).toHaveBeenCalledWith(
      '/api/admin/cloud/overview',
      expect.objectContaining({ params: { query: { from: '2026-12-01', to: '2026-12-10' } } })
    );
  });

  it('流水把 URL 参数映射成接口参数；placement 一起携带', async () => {
    const params = cloudPageParamsSchema.parse({
      userId: '9',
      endReason: 'swept',
      page: '2',
      pageSize: '50',
      placement: 'cloud_only',
    });
    const { result } = renderHook(() => useCloudUsageList(params, { from: '2026-12-01', to: '2026-12-10' }), {
      wrapper: createWrapper(queryClient),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const calls = vi.mocked(client.GET).mock.calls as unknown as Array<[string, { params: { query: Record<string, unknown> } }]>;
    const call = calls.find(([path]) => path === '/api/admin/cloud/usage');
    expect(call).toBeTruthy();
    expect(call?.[1]).toMatchObject({
      params: {
        query: expect.objectContaining({
          userId: 9,
          endReason: 'swept',
          page: 2,
          limit: 50,
          placement: 'cloud_only',
        }),
      },
    });
  });

  it('流水不传的筛选在请求里是 undefined（不过滤）', async () => {
    const params = cloudPageParamsSchema.parse({});
    const { result } = renderHook(() => useCloudUsageList(params, { from: '2026-12-01', to: '2026-12-10' }), {
      wrapper: createWrapper(queryClient),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const calls = vi.mocked(client.GET).mock.calls as unknown as Array<[string, { params: { query: Record<string, unknown> } }]>;
    const call = calls.find(([path]) => path === '/api/admin/cloud/usage');
    expect(call?.[1]).toMatchObject({
      params: { query: expect.objectContaining({ userId: undefined, endReason: undefined, page: 1, limit: 20 }) },
    });
  });

  it('价目与对账列表各自发请求', async () => {
    vi.mocked(client.GET).mockImplementation((async (path: string) => {
      if (path === '/api/admin/cloud/pricing') return pricingPayload;
      if (path === '/api/admin/cloud/reconciliation') return reconciliationPayload;
      return overviewPayload;
    }) as never);
    const { result: pricing } = renderHook(() => useCloudPricing(), { wrapper: createWrapper(queryClient) });
    const { result: recon } = renderHook(() => useCloudReconciliation('2026-12'), {
      wrapper: createWrapper(queryClient),
    });
    await waitFor(() => expect(pricing.current.isSuccess && recon.current.isSuccess).toBe(true));
    expect(vi.mocked(client.GET)).toHaveBeenCalledWith(
      '/api/admin/cloud/pricing',
      expect.objectContaining({ signal: expect.anything() })
    );
    expect(vi.mocked(client.GET)).toHaveBeenCalledWith(
      '/api/admin/cloud/reconciliation',
      expect.objectContaining({ params: { query: { period: '2026-12' } } })
    );
  });

  it('改价目成功后让整个 cloud 域失效', async () => {
    vi.mocked(client.PUT).mockResolvedValue({
      data: { success: true, message: '价目已更新', data: { providerKind: 'cloudflare' } },
      error: undefined,
      response: okResponse,
    } as never);
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useUpdateCloudPricing(), { wrapper: createWrapper(queryClient) });
    await act(async () => {
      await result.current.mutateAsync({ kind: 'cloudflare', body: { pricePerHour: 0.1 } });
    });
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['cloud'] }));
  });

  it('录对账成功后让整个 cloud 域失效', async () => {
    vi.mocked(client.POST).mockResolvedValue({
      data: { success: true, message: '对账记录已保存', data: { id: 1 } },
      error: undefined,
      response: okResponse,
    } as never);
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useUpsertCloudReconciliation(), { wrapper: createWrapper(queryClient) });
    await act(async () => {
      await result.current.mutateAsync({
        period: '2026-12',
        providerKind: 'cloudflare',
        reportedSeconds: 3600,
        reportedCost: 0.42,
        note: null,
      });
    });
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['cloud'] }));
  });
});
