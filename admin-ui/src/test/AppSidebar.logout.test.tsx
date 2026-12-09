import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { ApiError } from '@/api/errors';
import { TooltipProvider } from '@/components/ui/tooltip';
import { RequireAuth } from '@/features/auth';
import LoginPage from '@/features/auth/components/LoginPage';
import { AppSidebar } from '@/layouts/AppSidebar';

/**
 * 主动登出（AC-auth-21）：点「登出」后地址必须是 /login，不带 returnTo；退出后缓存被清空，
 * 按「后退」回到受保护页时先显示加载骨架、重新验证拿到 401 后才回登录页，全程不渲染
 * 上一个账号的受保护内容；登出失败也按已登出处理（A1.4）。
 *
 * 实现（与旧实现的差别）：
 * - AppSidebar.handleLogout 先 mutate 再 navigate('/login', { flushSync: true })：flushSync
 *   让路由切换同步提交，受保护壳和 RequireAuth 在「清缓存发生之前」就已卸载，登出的
 *   onSettled 里 queryClient.clear() 时没有任何观察者挂在受保护页上，守卫与全局 401
 *   处理都不会抢先把地址顶成 /login?returnTo=…。
 * - LoginPage 用 useIsMutating({ mutationKey: ['logout'] }) 挡住自动跳转：flushSync 切过来
 *   的那一刻缓存里还是上一个已登录用户，登出请求 settle（清缓存）之前不能弹回。
 * - useLogout 恢复规格要求的 queryClient.clear()（06 §5.3.1），失败也一样（A1.4/A1.10），
 *   统一放 onSettled。
 *
 * 时序钉法：登出点击用原生键盘事件（不走 RTL 的 fireEvent——它包着 act，React 19 会在
 * act 结束时把排队的路由 transition 一并提交，坏时序就复现不了）；中途只用 Promise.resolve
 * 链 flush 微任务（TanStack 的 mutation 链全在微任务里），React 调度器（宏任务）不跑，
 * 「导航 transition 未落地」的状态因此可以稳定停住。
 *
 * 路由器必须是数据路由（createMemoryRouter + RouterProvider）：flushSync 只在数据路由的
 * navigate 上生效，MemoryRouter + Routes 走不到真实路径。
 */
vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    DELETE: vi.fn(),
  },
}));

type MeResult = {
  data: { data: { user: Record<string, unknown> } } | null;
  error: unknown;
  response: { status: number };
};
type DeleteResult = { data: null; error: unknown; response: { status: number } };

/** 只 flush 微任务（不产生宏任务，React 调度器与 TanStack 的 notifyManager 都不会跑）；用于钉住「导航 transition 未落地」的坏时序 */
async function flushMicro(steps = 80) {
  for (let i = 0; i < steps; i += 1) await Promise.resolve();
}

/**
 * flush 一整轮：微任务链（TanStack 的 mutation await 链）+ 一个真实宏任务（TanStack v5 的
 * notifyManager 用 setTimeout(0) 调度观察者通知，纯微任务推不动它）+ React 渲染（act）。
 * 不依赖等待时长，高负载下也稳定。
 */
async function flushAll() {
  await act(async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  });
}

/** Radix 菜单项的键盘激活路径。不走 RTL 的 fireEvent：它包着 act，React 19 在 act 结束时会把排队的路由 transition 一并提交，坏时序就复现不了 */
function activateMenuItem(item: HTMLElement) {
  item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}

/** 与生产 query-client.ts 同构：401 时清缓存并回调跳转（跳转由测试注册到自己的 router） */
function makeQueryClient() {
  let onUnauthorized: (() => void) | undefined;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: false },
      mutations: { retry: false },
    },
    queryCache: new QueryCache({
      onError: (error) => {
        if (error instanceof ApiError && error.status === 401) {
          queryClient.clear();
          onUnauthorized?.();
        }
      },
    }),
  });
  return {
    queryClient,
    setOnUnauthorized: (fn: () => void) => {
      onUnauthorized = fn;
    },
  };
}

describe('AppSidebar 主动登出（AC-auth-21）', () => {
  let queryClient: QueryClient;
  let router: ReturnType<typeof createMemoryRouter>;
  let meResolve: (value: MeResult) => void;
  let deleteResolve: (value: DeleteResult) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(client.GET).mockImplementation(() => {
      const me = new Promise<MeResult>((resolve) => {
        meResolve = resolve;
      });
      void me;
      return me as never;
    });
    vi.mocked(client.DELETE).mockImplementation(() => {
      const del = new Promise<DeleteResult>((resolve) => {
        deleteResolve = resolve;
      });
      void del;
      return del as never;
    });
  });

  /** 数据路由 + 真实 LoginPage/RequireAuth/AppSidebar；登录态由调用方 resolve meResolve 决定 */
  function renderShell() {
    const { queryClient: qc, setOnUnauthorized } = makeQueryClient();
    queryClient = qc;
    router = createMemoryRouter(
      [
        { path: '/login', element: <LoginPage /> },
        {
          element: <RequireAuth />,
          children: [
            { path: '/users', element: <div data-testid="users-page">用户列表</div> },
            {
              path: '/dashboard',
              element: (
                <div>
                  <div data-testid="dashboard-page">仪表盘</div>
                  <AppSidebar mobileOpen={false} onMobileOpenChange={vi.fn()} />
                </div>
              ),
            },
          ],
        },
      ],
      { initialEntries: ['/dashboard'] }
    );
    // 与 App.tsx 的全局 401 处理同构：不在登录页时带着 returnTo 跳（Z-3：登录页不跳）
    setOnUnauthorized(() => {
      const { pathname, search } = router.state.location;
      if (pathname === '/login') return;
      void router.navigate(`/login?returnTo=${encodeURIComponent(`${pathname}${search}`)}`, { replace: true });
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </QueryClientProvider>
    );
  }

  /** 登录为管理员，展开账号菜单 */
  async function renderAsLoggedIn() {
    renderShell();
    meResolve({
      data: { data: { user: { id: 1, username: 'admin', role: 'admin' } } },
      error: null,
      response: { status: 200 },
    });
    await flushAll();
    expect(screen.getByTestId('dashboard-page')).toBeInTheDocument();
    expect(vi.mocked(client.GET)).toHaveBeenCalledTimes(1);
    const user = userEvent.setup();
    const menuTrigger = screen.getAllByTestId('sidebar-user-menu');
    const trigger = menuTrigger[0];
    if (!trigger) throw new Error('账号菜单触发按钮不存在');
    await user.click(trigger);
  }

  it('点「登出」后路由同步切到登录页（清缓存发生在守卫卸载之后），地址不带 returnTo', async () => {
    await renderAsLoggedIn();

    activateMenuItem(screen.getByTestId('user-menu-logout'));

    // 只 flush 微任务：mutation 启动链（到 DELETE 发出）全在微任务里；React 调度器是宏任务，
    // 不会跑——「导航 transition 未落地」的坏时序因此被钉住（旧实现 DOM 还停在 /dashboard）
    await flushMicro();

    // 铁断言（flushSync 路径）：DOM 此刻就应该是登录页、受保护壳已卸载。
    // 旧实现 navigate 走 transition（异步提交），此刻 DOM 还停在 /dashboard → 红；
    // 新实现先 mutate 再 flushSync 导航，同步提交 → 绿
    expect(vi.mocked(client.DELETE)).toHaveBeenCalledWith('/api/auth/session');
    expect(screen.queryByTestId('dashboard-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('user-menu-logout')).not.toBeInTheDocument();
    expect(screen.getByTestId('login-card')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toBe('');

    // 登出响应回来：onSettled 清缓存 + dispatch（此刻守卫已卸载，不会有人抢先重定向）
    deleteResolve({ data: null, error: null, response: { status: 200 } });
    await flushAll();

    // 缓存被清空（规格 06 §5.3.1）；登录页的 useCurrentUser 观察者重建为 pending 并重新验证
    expect(queryClient.getQueryData(['auth', 'me'])).toBeUndefined();
    expect(queryClient.getQueryCache().find({ queryKey: ['auth'] })).toBeUndefined();
    expect(vi.mocked(client.GET)).toHaveBeenCalledTimes(2);

    // 重新验证拿到 401 → 未登录 → 登录表单；全程落在 /login，无 returnTo
    meResolve({ data: null, error: { error: '登录已失效，请重新登录' }, response: { status: 401 } });
    await flushAll();
    expect(vi.mocked(client.GET)).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('login-card')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-page')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toBe('');
  });

  it('登出全程不弹回受保护页（登出请求进行中登录页不自动跳转）', async () => {
    await renderAsLoggedIn();

    activateMenuItem(screen.getByTestId('user-menu-logout'));
    await flushMicro();
    // flushSync 落地后、缓存还是「已登录」的时刻：登录页必须显示表单而不是弹回
    expect(screen.getByTestId('login-card')).toBeInTheDocument();

    deleteResolve({ data: null, error: null, response: { status: 200 } });
    await flushAll();
    meResolve({ data: null, error: { error: '登录已失效，请重新登录' }, response: { status: 401 } });
    await flushAll();

    expect(router.state.location.pathname).toBe('/login');
    expect(screen.getByTestId('login-card')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('users-page')).not.toBeInTheDocument();
  });

  it('登出失败（5xx）也按已登出处理：缓存被清、停在登录页（A1.4）', async () => {
    await renderAsLoggedIn();

    activateMenuItem(screen.getByTestId('user-menu-logout'));
    await flushMicro();
    expect(screen.getByTestId('login-card')).toBeInTheDocument();

    deleteResolve({ data: null, error: { error: '服务内部错误' }, response: { status: 500 } });
    await flushAll();

    // 失败也清缓存（onSettled），不残留上一个账号的数据
    expect(queryClient.getQueryData(['auth', 'me'])).toBeUndefined();
    expect(router.state.location.pathname).toBe('/login');
    // 清缓存后的重新验证：这次返回未登录，登录表单正常显示
    meResolve({ data: null, error: { error: '登录已失效，请重新登录' }, response: { status: 401 } });
    await flushAll();
    expect(screen.getByTestId('login-card')).toBeInTheDocument();
  });

  it('退出后按「后退」回受保护页：先加载骨架，不渲染内容，最终落在 /login?returnTo=…', async () => {
    await renderAsLoggedIn();

    activateMenuItem(screen.getByTestId('user-menu-logout'));
    await flushMicro();
    // 登出响应回来：清缓存、登录页的 current-user 重新验证开始（此刻仍在飞行中）
    deleteResolve({ data: null, error: null, response: { status: 200 } });
    await flushAll();
    expect(vi.mocked(client.GET)).toHaveBeenCalledTimes(2);

    // 模拟浏览器「后退」到 /users（受保护页）：发生在重新验证还在飞行的时刻
    act(() => {
      void router.navigate('/users');
    });
    await flushAll();

    // 铁断言：缓存已清，守卫必须先显示加载骨架，绝不渲染上一个账号的页面内容。
    // 94229a6（不清缓存）上守卫直接拿到旧数据、立刻渲染 users-page → 红
    expect(screen.getByTestId('auth-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('users-page')).not.toBeInTheDocument();
    // 登录页观察者随导航卸载会取消它的 fetch，守卫挂载后重新发一次：共 3 次
    expect(vi.mocked(client.GET)).toHaveBeenCalledTimes(3);

    // 重新验证拿到 401 → 未登录 → 守卫带 returnTo 回登录页（这里的 returnTo 是预期行为）
    meResolve({ data: null, error: { error: '登录已失效，请重新登录' }, response: { status: 401 } });
    await flushAll();

    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toBe('?returnTo=%2Fusers');
    expect(screen.queryByTestId('users-page')).not.toBeInTheDocument();
    expect(screen.getByTestId('login-card')).toBeInTheDocument();
  });

  it('重新验证已确认未登录后按「后退」回受保护页：不渲染内容，立刻被守卫送回 /login?returnTo=…', async () => {
    await renderAsLoggedIn();

    activateMenuItem(screen.getByTestId('user-menu-logout'));
    await flushMicro();
    deleteResolve({ data: null, error: null, response: { status: 200 } });
    await flushAll();
    // 登录页的重新验证已完成（401 → 未登录），此时按「后退」
    meResolve({ data: null, error: { error: '登录已失效，请重新登录' }, response: { status: 401 } });
    await flushAll();
    expect(screen.getByTestId('login-card')).toBeInTheDocument();

    act(() => {
      void router.navigate('/users');
    });
    await flushAll();

    // 缓存里已经是「未登录」：守卫不渲染任何受保护内容，直接带 returnTo 回登录页
    expect(screen.queryByTestId('users-page')).not.toBeInTheDocument();
    expect(vi.mocked(client.GET)).toHaveBeenCalledTimes(2); // fresh 的未登录结果不重拉
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toBe('?returnTo=%2Fusers');
    expect(screen.getByTestId('login-card')).toBeInTheDocument();
  });
});
