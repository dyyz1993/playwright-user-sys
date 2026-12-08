import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '@/api/client';
import { ApiError, toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import { DRAWER_LOG_PAGE_SIZE, DRAWER_SESSION_PAGE_SIZE } from './constants';
import type { UserListParams } from './schemas';
import type { BatchCreateResultSummary, BatchCreateRow } from './types';
import { toUserListQuery } from './utils';

type UserListResponse = paths['/api/admin/users']['get']['responses'][200]['content']['application/json'];
export type UserListQuery = NonNullable<paths['/api/admin/users']['get']['parameters']['query']>;
export type UserListData = UserListResponse['data'];
export type UserListItem = UserListData['items'][number];

type UserDetailResponse = paths['/api/admin/users/{id}']['get']['responses'][200]['content']['application/json'];
export type UserDetail = UserDetailResponse['data'];

type UserSessionStatsResponse =
  paths['/api/admin/users/{id}/session-stats']['get']['responses'][200]['content']['application/json'];
export type UserSessionStats = UserSessionStatsResponse['data'];

type UserSessionsResponse =
  paths['/api/admin/users/{id}/sessions']['get']['responses'][200]['content']['application/json'];
export type UserSessionsData = UserSessionsResponse['data'];
export type UserSessionItem = UserSessionsData['items'][number];

type UserLogsResponse = paths['/api/admin/users/{id}/logs']['get']['responses'][200]['content']['application/json'];
export type UserLogsData = UserLogsResponse['data'];
export type UserLogItem = UserLogsData['items'][number];

export type CreateUserBody = NonNullable<
  paths['/api/admin/users']['post']['requestBody']
>['content']['application/json'];
export type CreateUserResponse = paths['/api/admin/users']['post']['responses'][201]['content']['application/json'];

export type UpdateUserBody = NonNullable<
  paths['/api/admin/users/{id}']['put']['requestBody']
>['content']['application/json'];
export type UpdateUserResponse = paths['/api/admin/users/{id}']['put']['responses'][200]['content']['application/json'];

export type RechargeUserBody = NonNullable<
  paths['/api/admin/users/{id}/credits']['post']['requestBody']
>['content']['application/json'];
export type RechargeUserResponse =
  paths['/api/admin/users/{id}/credits']['post']['responses'][200]['content']['application/json'];

export type BatchRechargeBody = NonNullable<
  paths['/api/admin/users/batch-recharge']['post']['requestBody']
>['content']['application/json'];
export type BatchRechargeData =
  paths['/api/admin/users/batch-recharge']['post']['responses'][200]['content']['application/json']['data'];

export type BatchDeleteBody = NonNullable<
  paths['/api/admin/users/batch-delete']['post']['requestBody']
>['content']['application/json'];
export type BatchDeleteData =
  paths['/api/admin/users/batch-delete']['post']['responses'][200]['content']['application/json']['data'];

export type ResetApiKeyResponse =
  paths['/api/admin/users/{id}/reset-api-key']['post']['responses'][200]['content']['application/json'];

/** 导出 CSV 地址：仅带 search / role / status 三个筛选条件，不含分页与排序 */
export function buildUsersExportUrl(filters: {
  q?: string;
  role?: UserListParams['role'];
  status?: UserListParams['status'];
}): string {
  const params = new URLSearchParams();
  if (filters.q) params.set('search', filters.q);
  if (filters.role) params.set('role', filters.role);
  if (filters.status) params.set('status', filters.status);
  const qs = params.toString();
  return qs ? `/api/admin/users/export?${qs}` : '/api/admin/users/export';
}

export function useUserList(params: UserListParams) {
  const query = toUserListQuery(params);
  return useQuery({
    queryKey: ['users', 'list', query],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/users', {
        params: { query },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useUserDetail(id: number | null) {
  return useQuery({
    queryKey: ['users', 'detail', id],
    enabled: id !== null,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/users/{id}', {
        params: { path: { id: String(id) } },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useUserSessionStats(id: number | null) {
  return useQuery({
    queryKey: ['users', 'stats', id],
    enabled: id !== null,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/users/{id}/session-stats', {
        params: { path: { id: String(id) } },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useUserSessionList(id: number | null, page: number) {
  return useQuery({
    queryKey: ['users', 'sessions', id, page],
    enabled: id !== null,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/users/{id}/sessions', {
        params: { path: { id: String(id) }, query: { page, limit: DRAWER_SESSION_PAGE_SIZE } },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useUserLogList(id: number | null, page: number, enabled: boolean) {
  return useQuery({
    queryKey: ['users', 'logs', id, page],
    enabled: id !== null && enabled,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/users/{id}/logs', {
        params: { path: { id: String(id) }, query: { page, limit: DRAWER_LOG_PAGE_SIZE } },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}

/** 管理员按需取回单个用户的 API Key；不进 Query 缓存，由组件内存持有并在关闭时丢弃 */
export function useRevealUserApiKey() {
  return useMutation({
    mutationFn: async (id: number) => {
      const { data, error, response } = await client.GET('/api/users/{id}', {
        params: { path: { id: String(id) } },
      });
      if (error) throw toApiError(response, error);
      return data.data.api_key;
    },
  });
}

export function useCreateUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateUserBody) => {
      const { data, error, response } = await client.POST('/api/admin/users', { body });
      if (error) throw toApiError(response, error);
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['users'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export type BatchCreateInput = {
  bodies: CreateUserBody[];
  signal?: AbortSignal;
  onProgress?: (row: BatchCreateRow, index: number) => void;
};

/** 串行批量创建用户：在途请求不中断，409 标红继续，429 立即停止，全部结束后统一刷新一次列表 */
export function useBatchCreateUsers() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ bodies, signal, onProgress }: BatchCreateInput): Promise<BatchCreateResultSummary> => {
      const rows: BatchCreateRow[] = [];
      let rateLimited = false;
      let stopped = false;

      for (let i = 0; i < bodies.length; i += 1) {
        if (signal?.aborted) {
          stopped = true;
          break;
        }
        const body = bodies[i];
        try {
          const { data, error, response } = await client.POST('/api/admin/users', { body });
          if (error) {
            const apiError = toApiError(response, error);
            if (apiError.status === 401) throw apiError;
            if (apiError.status === 429) {
              const row: BatchCreateRow = { username: body.username, ok: false, error: '操作过于频繁' };
              rows.push(row);
              onProgress?.(row, i);
              rateLimited = true;
              stopped = true;
              break;
            }
            const errMessage = apiError.status === 409 ? apiError.message || '用户名已存在' : apiError.message;
            const row: BatchCreateRow = { username: body.username, ok: false, error: errMessage };
            rows.push(row);
            onProgress?.(row, i);
          } else {
            const row: BatchCreateRow = {
              username: data.data.username,
              ok: true,
              password: body.password,
              apiKey: data.data.api_key,
            };
            rows.push(row);
            onProgress?.(row, i);
          }
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) throw err;
          const apiError = toApiError(undefined, err);
          const row: BatchCreateRow = { username: body.username, ok: false, error: apiError.message };
          rows.push(row);
          onProgress?.(row, i);
        }
        if (signal?.aborted && i < bodies.length - 1) {
          stopped = true;
          break;
        }
      }

      return { rows, rateLimited, stopped };
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['users'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export function useUpdateUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id: number; body: UpdateUserBody }) => {
      const { data, error, response } = await client.PUT('/api/admin/users/{id}', {
        params: { path: { id: String(id) } },
        body,
      });
      if (error) throw toApiError(response, error);
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['users'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['auth', 'me'] }),
      ]);
    },
  });
}

export function useDeleteUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      const { data, error, response } = await client.DELETE('/api/admin/users/{id}', {
        params: { path: { id: String(id) } },
      });
      if (error) throw toApiError(response, error);
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['users'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
}

export function useBatchDeleteUsers() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: BatchDeleteBody) => {
      const { data, error, response } = await client.POST('/api/admin/users/batch-delete', { body });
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

export function useRechargeUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id: number; body: RechargeUserBody }) => {
      const { data, error, response } = await client.POST('/api/admin/users/{id}/credits', {
        params: { path: { id: String(id) } },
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

export function useBatchRechargeUsers() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: BatchRechargeBody) => {
      const { data, error, response } = await client.POST('/api/admin/users/batch-recharge', { body });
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

export function useResetUserApiKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      const { data, error, response } = await client.POST('/api/admin/users/{id}/reset-api-key', {
        params: { path: { id: String(id) } },
      });
      if (error) throw toApiError(response, error);
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['users'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['auth', 'me'] }),
      ]);
    },
  });
}
