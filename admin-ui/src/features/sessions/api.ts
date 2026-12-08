import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import type { UserOption } from '@/components/shared/UserSelect';
import type { SessionListParams } from './schemas';
import { isCustomDateRangeInvalid, toSessionListQuery, toSessionStatsQuery } from './utils';

type SessionListResponse = paths['/api/admin/sessions']['get']['responses'][200]['content']['application/json'];
type SessionDetailResponse = paths['/api/admin/sessions/{id}']['get']['responses'][200]['content']['application/json'];
type SessionStatsResponse = paths['/api/admin/sessions/stats']['get']['responses'][200]['content']['application/json'];
type BatchReleaseResponse =
  paths['/api/admin/sessions/batch-release']['post']['responses'][200]['content']['application/json'];
type RefreshStatusResponse =
  paths['/api/admin/sessions/refresh-status']['post']['responses'][200]['content']['application/json'];
type ReleaseOneResponse =
  paths['/api/admin/sessions/{id}/release']['post']['responses'][200]['content']['application/json'];

export type SessionListData = SessionListResponse['data'];
export type SessionItem = SessionListData['items'][number];
export type SessionListMeta = Pick<SessionListData, 'total' | 'page' | 'limit' | 'totalPages'>;
export type SessionDetail = SessionDetailResponse['data'];
export type SessionStats = SessionStatsResponse['data'];
export type SessionListQuery = NonNullable<paths['/api/admin/sessions']['get']['parameters']['query']>;
export type SessionStatsQuery = NonNullable<paths['/api/admin/sessions/stats']['get']['parameters']['query']>;
export type BatchReleaseResult = BatchReleaseResponse['data'];
export type RefreshStatusResult = RefreshStatusResponse['data'];
export type ReleaseSessionResult = ReleaseOneResponse['data'];

export type MachineOption = {
  id: string;
  hostname: string;
};

/** 单条会话的 API 端点路径（不含主机与 HTTP 方法，放在 api.ts 以遵守边界检查 R-/api/字面量） */
export function sessionApiEndpointPath(sessionId: string): string {
  return `/api/sessions/${sessionId}`;
}

type PollInterval = number | false;

export function useSessionStats(params: SessionListParams, pollInterval: PollInterval) {
  const query = toSessionStatsQuery(params);
  const invalidDate = isCustomDateRangeInvalid(params.dateRange, params.startDate, params.endDate);
  const missingCustomDate = params.dateRange === 'custom' && (!params.startDate || !params.endDate);

  return useQuery({
    queryKey: ['sessions', 'stats', query],
    queryFn: async ({ signal }): Promise<SessionStats> => {
      const { data, error, response } = await client.GET('/api/admin/sessions/stats', {
        params: { query },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    enabled: !invalidDate && !missingCustomDate,
    refetchInterval: pollInterval,
  });
}

export function useSessionList(params: SessionListParams, pollInterval: PollInterval) {
  const query = toSessionListQuery(params);
  const invalidDate = isCustomDateRangeInvalid(params.dateRange, params.startDate, params.endDate);
  const missingCustomDate = params.dateRange === 'custom' && (!params.startDate || !params.endDate);

  return useQuery({
    queryKey: ['sessions', 'list', query],
    queryFn: async ({ signal }): Promise<SessionListData> => {
      const { data, error, response } = await client.GET('/api/admin/sessions', {
        params: { query },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    enabled: !invalidDate && !missingCustomDate,
    placeholderData: keepPreviousData,
    refetchInterval: pollInterval,
  });
}

export function useSessionDetail(id: string) {
  return useQuery({
    queryKey: ['sessions', 'detail', id],
    queryFn: async ({ signal }): Promise<SessionDetail> => {
      const { data, error, response } = await client.GET('/api/admin/sessions/{id}', {
        params: { path: { id } },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    enabled: id.length > 0,
  });
}

export function useMachineOptions() {
  return useQuery({
    queryKey: ['machines', 'options'],
    queryFn: async ({ signal }): Promise<MachineOption[]> => {
      const { data, error, response } = await client.GET('/api/admin/machines', { signal });
      if (error) throw toApiError(response, error);
      return data.data.items.map((item) => ({
        id: item.id,
        hostname: item.hostname,
      }));
    },
    staleTime: 60_000,
  });
}

export function useReleaseSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string): Promise<ReleaseSessionResult> => {
      const { data, error, response } = await client.POST('/api/admin/sessions/{id}/release', {
        params: { path: { id } },
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['credits'] });
    },
  });
}

export function useBatchReleaseSessions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (sessionIds: string[]): Promise<BatchReleaseResult> => {
      const { data, error, response } = await client.POST('/api/admin/sessions/batch-release', {
        body: { sessionIds },
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['credits'] });
    },
  });
}

export function useRefreshSessionStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (sessionIds: string[]): Promise<RefreshStatusResult> => {
      const { data, error, response } = await client.POST('/api/admin/sessions/refresh-status', {
        body: { sessionIds },
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
}

/** 供共享 UserSelect 注入的搜索函数 */
export async function searchUsers(keyword: string, signal: AbortSignal): Promise<UserOption[]> {
  const trimmed = keyword.trim();
  const query: {
    page: string;
    limit: string;
    sort: 'username';
    order: 'asc';
    search?: string;
  } = {
    page: '1',
    limit: '20',
    sort: 'username',
    order: 'asc',
  };
  if (trimmed) query.search = trimmed;

  const { data, error, response } = await client.GET('/api/admin/users', {
    params: { query },
    signal,
  });
  if (error) throw toApiError(response, error);
  return data.data.items.map((item) => ({
    id: item.id,
    username: item.username,
    credits: item.credits,
  }));
}

/** 供共享 UserSelect 注入的按 ID 回显函数（404 视为 null） */
export async function lookupUser(id: number, signal: AbortSignal): Promise<UserOption | null> {
  const { data, error, response } = await client.GET('/api/admin/users/{id}', {
    params: { path: { id: String(id) } },
    signal,
  });
  if (error) {
    if (response?.status === 404) return null;
    throw toApiError(response, error);
  }
  return {
    id: data.data.id,
    username: data.data.username,
    credits: data.data.credits,
  };
}
