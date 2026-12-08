import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import type { StorageCleanupType } from './constants';
import type { StorageListParams } from './schemas';
import { toStorageListQuery } from './utils';

type StorageSystemStatsResponse =
  paths['/api/admin/storage/system-stats']['get']['responses'][200]['content']['application/json'];
type StorageUserListResponse =
  paths['/api/admin/storage/stats']['get']['responses'][200]['content']['application/json'];
type StorageCleanupResponse =
  paths['/api/admin/storage/cleanup']['post']['responses'][200]['content']['application/json'];
type StorageCleanupAllResponse =
  paths['/api/admin/storage/cleanup-all']['post']['responses'][200]['content']['application/json'];

export type StorageSystemStats = StorageSystemStatsResponse['data'];
export type StorageUserListData = StorageUserListResponse['data'];
export type StorageUserItem = StorageUserListData['users'][number];
export type StorageUserMachine = NonNullable<StorageUserItem['machines']>[number];
export type StorageListQuery = NonNullable<paths['/api/admin/storage/stats']['get']['parameters']['query']>;
export type CleanupResult = StorageCleanupResponse['data'];
export type CleanupExpiredResult = StorageCleanupAllResponse['data'];

export type StorageCleanupBody = {
  userIds: number[];
  type: StorageCleanupType;
};

export type CleanupExpiredBody = {
  days: number;
};

export function useStorageSystemStats() {
  return useQuery({
    queryKey: ['storage', 'system-stats'],
    queryFn: async ({ signal }): Promise<StorageSystemStats> => {
      const { data, error, response } = await client.GET('/api/admin/storage/system-stats', { signal });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useStorageUserList(params: StorageListParams) {
  const query = toStorageListQuery(params);
  return useQuery({
    queryKey: ['storage', 'users', query],
    queryFn: async ({ signal }): Promise<StorageUserListData> => {
      const { data, error, response } = await client.GET('/api/admin/storage/stats', {
        params: { query },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    placeholderData: keepPreviousData,
  });
}

export function useCleanupStorageMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: StorageCleanupBody): Promise<CleanupResult> => {
      const { data, error, response } = await client.POST('/api/admin/storage/cleanup', { body });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['storage'] });
    },
  });
}

export function useCleanupExpiredStorageMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: CleanupExpiredBody): Promise<CleanupExpiredResult> => {
      const { data, error, response } = await client.POST('/api/admin/storage/cleanup-all', { body });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['storage'] });
    },
  });
}
