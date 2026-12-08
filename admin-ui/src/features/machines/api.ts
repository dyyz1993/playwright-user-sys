import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import { MACHINE_SESSIONS_LIMIT } from './constants';
import type { MachineListParams } from './schemas';
import { toMachineDetailPlaceholder, toMachineListQuery } from './utils';

export type MachineListResponse = paths['/api/admin/machines']['get']['responses'][200]['content']['application/json'];
export type MachineListData = MachineListResponse['data'];
export type MachineItem = MachineListData['items'][number];
export type MachineListQuery = NonNullable<paths['/api/admin/machines']['get']['parameters']['query']>;

export type MachineDetailResponse =
  paths['/api/admin/machines/{id}']['get']['responses'][200]['content']['application/json'];
export type MachineDetail = MachineDetailResponse['data'];

export type MachineSessionsResponse =
  paths['/api/machines/{id}/sessions']['get']['responses'][200]['content']['application/json'];
export type MachineSessionItem = MachineSessionsResponse['data'][number];

export type CreateMachineBody = paths['/api/admin/machines']['post']['requestBody']['content']['application/json'];
export type CreateMachineResponse =
  paths['/api/admin/machines']['post']['responses'][201]['content']['application/json'];

export type UpdateMachineBody = paths['/api/admin/machines/{id}']['put']['requestBody']['content']['application/json'];
export type UpdateMachineResponse =
  paths['/api/admin/machines/{id}']['put']['responses'][200]['content']['application/json'];

export type HealthCheckResponse =
  paths['/api/admin/machines/{id}/health-check']['post']['responses'][200]['content']['application/json'];
export type HealthCheckResult = HealthCheckResponse['data'];

export type BatchHealthCheckResponse =
  paths['/api/admin/machines/health-check/batch']['post']['responses'][200]['content']['application/json'];
export type BatchHealthCheckResult = BatchHealthCheckResponse['data'];

export type BatchRestartResponse =
  paths['/api/admin/machines/batch-restart']['post']['responses'][200]['content']['application/json'];
export type BatchRestartResult = BatchRestartResponse['data'];

export function useMachineList(params: MachineListParams) {
  const query = toMachineListQuery(params);
  return useQuery({
    queryKey: ['machines', 'list', query],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/machines', {
        params: { query },
        signal,
      });
      if (error || !data) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useMachineDetail(id: string | null) {
  const queryClient = useQueryClient();
  let cachedFallback: MachineDetail | undefined;
  if (id) {
    const cachedLists = queryClient.getQueriesData<MachineListData>({ queryKey: ['machines', 'list'] });
    for (const [, list] of cachedLists) {
      const matched = list?.items.find((item) => item.id === id);
      if (matched) {
        cachedFallback = toMachineDetailPlaceholder(matched);
        break;
      }
    }
  }
  const query = useQuery({
    queryKey: ['machines', 'detail', id],
    enabled: Boolean(id),
    placeholderData: cachedFallback,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/machines/{id}', {
        params: { path: { id: id ?? '' } },
        signal,
      });
      if (error || !data) throw toApiError(response, error);
      return data.data;
    },
  });
  // TanStack Query 在错误态下会清空 placeholderData，这里把列表缓存兜底返回给抽屉做「降级展示 + 顶部重试条」
  return { ...query, fallbackData: cachedFallback };
}

export function useMachineSessions(id: string | null) {
  return useQuery({
    queryKey: ['machines', 'sessions', id],
    enabled: Boolean(id),
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/machines/{id}/sessions', {
        params: {
          path: { id: id ?? '' },
          query: { status: 'active', limit: String(MACHINE_SESSIONS_LIMIT) },
        },
        signal,
      });
      if (error || !data) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useCreateMachine() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateMachineBody) => {
      const { data, error, response } = await client.POST('/api/admin/machines', { body });
      if (error || !data) throw toApiError(response, error);
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['machines'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export function useUpdateMachine() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateMachineBody }) => {
      const { data, error, response } = await client.PUT('/api/admin/machines/{id}', {
        params: { path: { id } },
        body,
      });
      if (error || !data) throw toApiError(response, error);
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['machines'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export function useDeleteMachine() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      // 后端 DELETE 路由声明了对象请求体，必须显式传空对象 {}
      const { data, error, response } = await client.DELETE('/api/machines/{id}', {
        params: { path: { id } },
        body: {},
      });
      if (error || !data) throw toApiError(response, error);
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['machines'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export function useRestartMachine() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data, error, response } = await client.POST('/api/machines/{id}/restart', {
        params: { path: { id } },
      });
      if (error || !data) throw toApiError(response, error);
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['machines'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export function useMarkMachineOffline() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data, error, response } = await client.POST('/api/machines/{id}/offline', {
        params: { path: { id } },
      });
      if (error || !data) throw toApiError(response, error);
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['machines'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export function useBatchRestartMachines() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (machineIds: string[]) => {
      const { data, error, response } = await client.POST('/api/admin/machines/batch-restart', {
        body: { machineIds },
      });
      if (error || !data) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['machines'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export function useCheckMachineHealth() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data, error, response } = await client.POST('/api/admin/machines/{id}/health-check', {
        params: { path: { id } },
      });
      if (error || !data) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['machines'] });
    },
  });
}

export function useBatchCheckMachineHealth() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (machineIds: string[]) => {
      const { data, error, response } = await client.POST('/api/admin/machines/health-check/batch', {
        body: { machineIds },
      });
      if (error || !data) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['machines'] });
    },
  });
}
