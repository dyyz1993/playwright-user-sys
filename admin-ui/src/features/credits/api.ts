import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import type { UserOption } from '@/components/shared/UserSelect';
import type { CreditListParams } from './schemas';
import { toCreditHistoryQuery } from './utils';

type CreditHistoryResponse =
  paths['/api/admin/credits/history']['get']['responses'][200]['content']['application/json'];
export type CreditHistoryQuery = NonNullable<paths['/api/admin/credits/history']['get']['parameters']['query']>;
export type CreditHistoryData = CreditHistoryResponse['data'];
export type CreditHistoryItem = CreditHistoryData['items'][number];

export function useCreditHistoryList(params: CreditListParams, options?: { enabled?: boolean }) {
  const query = toCreditHistoryQuery(params);
  return useQuery({
    queryKey: ['credits', 'list', query],
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/admin/credits/history', {
        params: { query },
        signal,
      });
      if (error || !data) throw toApiError(response, error);
      return data.data;
    },
  });
}

/** 注入给共享 UserSelect 的用户搜索函数（普通函数，不建 Query） */
export async function searchUsers(keyword: string, signal: AbortSignal): Promise<UserOption[]> {
  const trimmed = keyword.trim();
  const query: NonNullable<paths['/api/admin/users']['get']['parameters']['query']> = {
    page: '1',
    limit: '20',
    sort: 'username',
    order: 'asc',
    ...(trimmed ? { search: trimmed } : {}),
  };
  const { data, error, response } = await client.GET('/api/admin/users', {
    params: { query },
    signal,
  });
  if (error || !data) throw toApiError(response, error);
  return data.data.items.map((item) => ({
    id: item.id,
    username: item.username,
    credits: item.credits,
  }));
}

/** 注入给共享 UserSelect 的单用户回显函数：404 返回 null，其它错误抛 ApiError */
export async function lookupUser(id: number, signal: AbortSignal): Promise<UserOption | null> {
  const { data, error, response } = await client.GET('/api/admin/users/{id}', {
    params: { path: { id: String(id) } },
    signal,
  });
  if (response?.status === 404) return null;
  if (error || !data) throw toApiError(response, error);
  return {
    id: data.data.id,
    username: data.data.username,
    credits: data.data.credits,
  };
}
