import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import { RECENT_SESSION_LIMIT, USER_OPTIONS_LIMIT } from './constants';
import { getStatsPollInterval } from './utils';

type DashboardStatsResponse =
  paths['/api/admin/dashboard/stats']['get']['responses'][200]['content']['application/json'];
export type DashboardStats = DashboardStatsResponse['data'];

type RecentSessionsResponse = paths['/api/admin/sessions']['get']['responses'][200]['content']['application/json'];
export type RecentSession = RecentSessionsResponse['data']['items'][number];

type DashboardMachinesResponse = paths['/api/admin/machines']['get']['responses'][200]['content']['application/json'];
export type DashboardMachine = DashboardMachinesResponse['data']['items'][number];

type HealthCheckResponse =
  paths['/api/admin/machines/{id}/health-check']['post']['responses'][200]['content']['application/json'];
export type MachineHealthCheckResult = HealthCheckResponse['data'];

type CreateUserResponse = paths['/api/admin/users']['post']['responses'][201]['content']['application/json'];
export type QuickCreateUserResponseData = CreateUserResponse['data'];

type CreateUserBody = paths['/api/admin/users']['post']['requestBody']['content']['application/json'];
export type QuickCreateUserPayload = Pick<CreateUserBody, 'username' | 'password' | 'email' | 'role' | 'credits'>;

type RechargeResponse = paths['/api/admin/users/{id}/credits']['post']['responses'][200]['content']['application/json'];
export type QuickRechargeResponseData = RechargeResponse['data'];

type RechargeBody = paths['/api/admin/users/{id}/credits']['post']['requestBody']['content']['application/json'];
export type QuickRechargePayload = Pick<RechargeBody, 'amount' | 'reason'>;

export type RechargeUserOption = {
  id: number;
  username: string;
  credits: number;
};

export function useDashboardStats() {
  return useQuery<DashboardStats>({
    queryKey: ['dashboard', 'stats'],
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/dashboard/stats', { signal });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      if (query.state.status === 'error' || query.state.error !== null) return false;
      return getStatsPollInterval(query.state.data?.activeSessions);
    },
    refetchIntervalInBackground: false,
  });
}

export function useRecentSessions() {
  return useQuery<RecentSession[]>({
    queryKey: ['dashboard', 'recent-sessions'],
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/sessions', {
        params: {
          query: {
            page: 1,
            limit: RECENT_SESSION_LIMIT,
            sort: 'created_at',
            order: 'desc',
          },
        },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data.items;
    },
    placeholderData: keepPreviousData,
  });
}

export function useDashboardMachines() {
  return useQuery<DashboardMachine[]>({
    queryKey: ['dashboard', 'machines'],
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/machines', { signal });
      if (error) throw toApiError(response, error);
      return data.data.items;
    },
    placeholderData: keepPreviousData,
  });
}

export async function searchUsers(keyword: string, signal: AbortSignal): Promise<RechargeUserOption[]> {
  const trimmed = keyword.trim();
  const query = trimmed
    ? { page: '1', limit: String(USER_OPTIONS_LIMIT), search: trimmed }
    : { page: '1', limit: String(USER_OPTIONS_LIMIT) };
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

export async function lookupUser(id: number, signal: AbortSignal): Promise<RechargeUserOption | null> {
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

export function useQuickCreateUser() {
  const queryClient = useQueryClient();
  return useMutation<QuickCreateUserResponseData, Error, QuickCreateUserPayload>({
    mutationFn: async (body) => {
      const { data, error, response } = await client.POST('/api/admin/users', { body });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['users'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export function useQuickRecharge() {
  const queryClient = useQueryClient();
  return useMutation<QuickRechargeResponseData, Error, { userId: number; body: QuickRechargePayload }>({
    mutationFn: async ({ userId, body }) => {
      const { data, error, response } = await client.POST('/api/admin/users/{id}/credits', {
        params: { path: { id: String(userId) } },
        body,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['users'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['credits'] }),
        queryClient.invalidateQueries({ queryKey: ['auth', 'me'] }),
      ]);
    },
  });
}

export function useRestartMachine() {
  const queryClient = useQueryClient();
  return useMutation<{ id?: string; message?: string; success?: boolean }, Error, string>({
    mutationFn: async (machineId) => {
      const { data, error, response } = await client.POST('/api/machines/{id}/restart', {
        params: { path: { id: machineId } },
      });
      if (error) throw toApiError(response, error);
      return data;
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['machines'] }),
      ]);
    },
  });
}

export function useMachineHealthCheck() {
  const queryClient = useQueryClient();
  return useMutation<MachineHealthCheckResult, Error, string>({
    mutationFn: async (machineId) => {
      const { data, error, response } = await client.POST('/api/admin/machines/{id}/health-check', {
        params: { path: { id: machineId } },
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['machines'] }),
      ]);
    },
  });
}
