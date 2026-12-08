import { client } from './client';
import { toApiError } from './errors';
import type { paths } from './schema';

type UserListItem =
  paths['/api/admin/users']['get']['responses'][200]['content']['application/json']['data']['items'][number];
type MachineListItem =
  paths['/api/admin/machines']['get']['responses'][200]['content']['application/json']['data']['items'][number];

/** 命令面板里显示的用户：只要 id 和用户名 */
export type SearchUser = Pick<UserListItem, 'id' | 'username'>;
/** 命令面板里显示的机器：只要 id、主机名、IP */
export type SearchMachine = Pick<MachineListItem, 'id' | 'hostname' | 'ip'>;

/** 按用户名搜用户，最多 8 条。接口的 limit 是字符串（05 第 2.2 节） */
export async function searchUsers(keyword: string, signal: AbortSignal): Promise<SearchUser[]> {
  const { data, error, response } = await client.GET('/api/admin/users', {
    params: { query: { search: keyword, limit: '8' } },
    signal,
  });
  if (error) throw toApiError(response, error);
  return data.data.items.map((item) => ({ id: item.id, username: item.username }));
}

/** 按主机名 / IP 搜机器（接口不分页） */
export async function searchMachines(keyword: string, signal: AbortSignal): Promise<SearchMachine[]> {
  const { data, error, response } = await client.GET('/api/admin/machines', {
    params: { query: { search: keyword } },
    signal,
  });
  if (error) throw toApiError(response, error);
  return data.data.items.map((item) => ({ id: item.id, hostname: item.hostname, ip: item.ip }));
}
