import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '../components/LoginPage';

/**
 * LoginPage 自动跳转与登出挡板（AC-auth-21）：
 * - 已登录用户访问 /login 时自动跳走（A1.6 第 3 条）；
 * - flushSync 登出切换把人送到 /login 的那一刻，缓存里还是上一个已登录用户，
 *   登出 mutation（mutationKey ['logout']）settle（清缓存）之前不得自动弹回，
 *   否则守卫会重新验证拿到 401，抢在 /login 落地前带上 returnTo 重定向。
 *
 * 不 mock useCurrentUser：用真实 QueryClient 的缓存造「已登录」状态，走数据路由
 * （createMemoryRouter + RouterProvider），跳转行为与生产一致。
 */

const ADMIN = { id: 1, username: 'admin', role: 'admin' };

function renderLoginPage(queryClient: QueryClient) {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '/dashboard', element: <div data-testid="dashboard-page">仪表盘</div> },
    ],
    { initialEntries: ['/login'] }
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  return router;
}

describe('LoginPage 自动跳转（AC-auth-21）', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 5 * 60_000 }, mutations: { retry: false } },
    });
  });

  it('已登录（缓存有用户、没有登出请求在跑）时自动跳转到首页', () => {
    queryClient.setQueryData(['auth', 'me'], ADMIN);
    const router = renderLoginPage(queryClient);

    // 旧代码（不带任何条件）也跳走 → 绿；这一条钉住规格 A1.6 第 3 条的正向行为
    expect(screen.queryByTestId('login-card')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/dashboard');
  });

  it('登出请求进行中（mutationKey=logout 的 mutation pending）时不弹回，表单正常显示', () => {
    queryClient.setQueryData(['auth', 'me'], ADMIN);
    // 模拟 flushSync 切过来的现场：登出 mutation 已置为 pending（mutationFn 尚未被调用也不影响），
    // 缓存仍是已登录
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationKey: ['logout'],
      mutationFn: () => new Promise<null>(() => {}),
    });
    void mutation.execute(undefined);

    const router = renderLoginPage(queryClient);

    // 旧代码（94229a6 之前与之后都没有这个挡板）会立刻 <Navigate> 弹回 dashboard → 红；
    // 新代码用 useIsMutating 挡住 → 显示登录表单
    expect(screen.getByTestId('login-card')).toBeInTheDocument();
    expect(screen.getByTestId('login-username')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('登出请求结束后挡板解除，恢复「已登录自动跳转」的正常行为', async () => {
    queryClient.setQueryData(['auth', 'me'], ADMIN);
    let resolveMutation: (() => void) | undefined;
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationKey: ['logout'],
      mutationFn: () =>
        new Promise<null>((resolve) => {
          resolveMutation = () => resolve(null);
        }),
    });
    void mutation.execute(undefined);
    const router = renderLoginPage(queryClient);
    expect(screen.getByTestId('login-card')).toBeInTheDocument();

    // mutationFn 在 execute 第一个 await 之后的微任务里才被调用：先让启动链跑完
    await act(async () => {
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
    });
    expect(mutation.state.status).toBe('pending');

    // 手动 settle（测试里没有清缓存；挡板解除后按 A1.6 第 3 条跳走）。
    // resolve → 执行 await 链 → dispatch → notifyManager（setTimeout）派发通知，
    // 需要若干轮宏任务才轮到 React 更新
    await act(async () => {
      resolveMutation?.();
      for (let round = 0; round < 3; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });

    expect(screen.queryByTestId('login-card')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/dashboard');
  });
});
