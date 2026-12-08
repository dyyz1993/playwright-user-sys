import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import type { LogListParams } from './schemas';
import { toLogListQuery, toLogStatsQuery } from './utils';

export type LogListResponse =
  paths['/api/admin/operation-logs']['get']['responses'][200]['content']['application/json'];
export type LogStatsResponse =
  paths['/api/admin/operation-logs/stats']['get']['responses'][200]['content']['application/json'];

export type LogListData = LogListResponse['data'];
export type LogListItem = LogListData['items'][number];
export type LogListQuery = NonNullable<paths['/api/admin/operation-logs']['get']['parameters']['query']>;

export type LogStatsData = LogStatsResponse['data'];
export type LogStatsQuery = NonNullable<paths['/api/admin/operation-logs/stats']['get']['parameters']['query']>;

export function useOperationLogList(params: LogListParams, options?: { enabled?: boolean }) {
  const query = toLogListQuery(params);
  return useQuery({
    queryKey: ['logs', 'list', query],
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/operation-logs', {
        params: { query },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });
}

export function useOperationLogStats(params: LogListParams) {
  const query = toLogStatsQuery(params);
  return useQuery({
    queryKey: ['logs', 'stats', query],
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/operation-logs/stats', {
        params: { query },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}
