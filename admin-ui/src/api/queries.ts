import { useMutation, useQuery } from '@tanstack/react-query';
import { client } from './client';
import { toApiError } from './errors';
import type { paths } from './schema';

type MeUser = paths['/api/auth/me']['get']['responses'][200]['content']['application/json']['data']['user'];
/** 并行运行期间 /api/auth/me 仍会下发 api_key（旧个人资料页要用）。这里从类型和运行时两头都把它去掉，免得被缓存或误用 */
export type CurrentUser = Omit<MeUser, 'api_key'>;

type RuntimeConfig = paths['/api/config']['get']['responses'][200]['content']['application/json']['data'];

export function useCurrentUser() {
  return useQuery({
    queryKey: ['auth', 'me'],
    queryFn: async ({ signal }): Promise<CurrentUser | null> => {
      const { data, error, response } = await client.GET('/api/auth/me', { signal });
      if (error) {
        if (response.status === 401) return null;
        throw toApiError(response, error);
      }
      const { api_key: _apiKey, ...user } = data.data.user;
      void _apiKey;
      return user satisfies CurrentUser;
    },
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** 运行时配置；后端带 60 秒缓存头，这里的 staleTime 与它一致 */
export function useRuntimeConfig() {
  return useQuery({
    queryKey: ['config'],
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/config', { signal });
      if (error) throw toApiError(response, error);
      return data.data satisfies RuntimeConfig;
    },
    staleTime: 60_000,
  });
}

export function useLogout() {
  return useMutation({
    mutationFn: async () => {
      const { error, response } = await client.DELETE('/api/auth/session');
      if (error) throw toApiError(response, error);
      return null;
    },
    // 注意：这里不能 queryClient.clear()。导航去 /login 走 React Router 的 transition，负载高时
    // 迟迟不落地；缓存在登出响应一回来就清掉，会让还挂在受保护路由上的 RequireAuth 立刻观察到
    // 未登录、抢先重定向到 /login?returnTo=…（AC-auth-21）。清缓存的时机由调用方定：侧栏在
    // 路由离开受保护壳、守卫已卸载后清（AppSidebar 的卸载清理）
  });
}
