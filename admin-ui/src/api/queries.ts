import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
  const queryClient = useQueryClient();
  return useMutation({
    // mutationKey 供登录页的 useIsMutating 识别「登出还在进行中」（挡住自动弹回）
    mutationKey: ['logout'],
    mutationFn: async () => {
      const { error, response } = await client.DELETE('/api/auth/session');
      if (error) throw toApiError(response, error);
      return null;
    },
    // 成功后清缓存是规格要求（06 §5.3.1：onSuccess 里 queryClient.clear()）；失败也按
    // 已登出处理、一样清缓存（02 A1-登录 A1.4/A1.10），所以统一放在 onSettled。
    // 竞态不在这里消除，而是靠调用方（AppSidebar.handleLogout）先用 flushSync 导航把
    // 受保护壳和守卫同步卸载：清缓存发生时没有任何观察者挂在受保护页上，守卫与全局
    // 401 处理都不会抢先把地址顶成 /login?returnTo=…（AC-auth-21）。
    // 本 hook 的回调先于终态 dispatch 执行（v5 实现），clear 同步生效后观察者看到的
    // 重组结果是「pending + 重新验证」，不会经过「还显示旧用户」的中间态
    onSettled: () => queryClient.clear(),
  });
}
