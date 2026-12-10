import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import type { CloudPageParams } from './schemas';
import type { CloudPricingUpdateBody, CloudRangeValue, CloudReconciliationUpsertBody, CloudUsageQuery } from './types';

type CloudOverviewResponse = paths['/api/admin/cloud/overview']['get']['responses'][200]['content']['application/json'];
type CloudUsageListResponse = paths['/api/admin/cloud/usage']['get']['responses'][200]['content']['application/json'];
type CloudPricingListResponse =
  paths['/api/admin/cloud/pricing']['get']['responses'][200]['content']['application/json'];
type CloudReconciliationListResponse =
  paths['/api/admin/cloud/reconciliation']['get']['responses'][200]['content']['application/json'];

type OverviewQuery = { from?: string; to?: string };

export function useCloudOverview(params: OverviewQuery) {
  return useQuery({
    queryKey: ['cloud', 'overview', params],
    queryFn: async ({ signal }): Promise<CloudOverviewResponse['data']> => {
      const { data, error, response } = await client.GET('/api/admin/cloud/overview', {
        params: { query: params },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    placeholderData: keepPreviousData,
  });
}

/** URL 参数 → 流水接口参数；时间窗口由页面用 resolveCloudRange 算好传入，「全部」的筛选不携带 */
export function toCloudUsageQuery(params: CloudPageParams, range: CloudRangeValue): CloudUsageQuery {
  return {
    from: range.from,
    to: range.to,
    userId: params.userId,
    machineId: undefined,
    provider: undefined,
    providerKind: undefined,
    endReason: params.endReason,
    page: params.page,
    limit: params.pageSize,
  };
}

export function useCloudUsageList(params: CloudPageParams, range: CloudRangeValue) {
  const { placement } = params;
  const query = toCloudUsageQuery(params, range);
  return useQuery({
    queryKey: ['cloud', 'usage', placement ? { ...query, placement } : query],
    queryFn: async ({ signal }): Promise<CloudUsageListResponse['data']> => {
      // TODO(PR-2b)：usage 的筛选参数还没有 placement（点名只走云端 / 自动兜底），PR-2b 合并补上后删掉断言
      const fullQuery = placement ? ({ ...query, placement } as CloudUsageQuery) : query;
      const { data, error, response } = await client.GET('/api/admin/cloud/usage', {
        params: { query: fullQuery },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    placeholderData: keepPreviousData,
  });
}

export function useCloudPricing() {
  return useQuery({
    queryKey: ['cloud', 'pricing'],
    queryFn: async ({ signal }): Promise<CloudPricingListResponse['data']> => {
      const { data, error, response } = await client.GET('/api/admin/cloud/pricing', { signal });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useUpdateCloudPricing() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ kind, body }: { kind: string; body: CloudPricingUpdateBody }) => {
      const { data, error, response } = await client.PUT('/api/admin/cloud/pricing/{kind}', {
        params: { path: { kind } },
        body,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['cloud'] });
    },
  });
}

export function useCloudReconciliation(period?: string) {
  return useQuery({
    queryKey: ['cloud', 'reconciliation', period ?? null],
    queryFn: async ({ signal }): Promise<CloudReconciliationListResponse['data']> => {
      const { data, error, response } = await client.GET('/api/admin/cloud/reconciliation', {
        params: { query: period ? { period } : undefined },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useUpsertCloudReconciliation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: CloudReconciliationUpsertBody) => {
      const { data, error, response } = await client.POST('/api/admin/cloud/reconciliation', { body });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['cloud'] });
    },
  });
}
