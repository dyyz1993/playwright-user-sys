import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TooltipProvider } from '@/components/ui/tooltip';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { RequireAuth } from '@/features/auth';
import { AppSidebar } from '@/layouts/AppSidebar';

/**
 * 主动登出的竞态（AC-auth-21）：点「登出」后地址必须是 /login，不带 returnTo。
 * 旧写法有两条会把 RequireAuth 顶成「未登录」的路径，都发生在 navigate('/login') 的
 * transition 尚未提交、守卫还挂在 /dashboard 上的时候：
 * 1. 登出成功回调里的 queryClient.clear()（同步生效）→ 守卫观察到 current-user 变 null，
 *    抢先 <Navigate to="/login?returnTo=…">（真实浏览器实测：URL 先停在 /dashboard，
 *    随后变成 /login?returnTo=%2Fdashboard）；
 * 2. 卸载 cleanup 里的 clear()：React 提交 transition 时 cleanup 先于守卫的卸载渲染窗口
 *    执行，clear 触发 me 重拉 → 401 → null → 同样的抢跑重定向（真机探针实测）。
 * 新写法：登出时只把查询标记失效且不自动重拉（refetchType:'none'），守卫全程看到已有
 * 数据；登录页挂载时数据已 stale 才重新拉取。
 *
 * 时序钉法：登出点击用原生键盘事件（不走 RTL 的 fireEvent——它包着 act，React 19 会在
 * act 结束时把排队的路由 transition 一并提交，坏时序就复现不了）；中途只用 Promise.resolve
 * 链 flush 微任务（TanStack 的 mutation 链全在微任务里），React 调度器（宏任务）不跑。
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
type DeleteResult = { data: null; error: null; response: { status: number } };

/** 只 flush 微任务（不产生宏任务，React 调度器不会跑）；步数覆盖 TanStack mutation 的 await 链 */
async function flushMicro(steps = 80) {
  for (let i = 0; i < steps; i += 1) await Promise.resolve();
}

/** Radix 菜单项的键盘激活路径。不走 RTL 的 fireEvent：它包着 act，React 19 在 act 结束时会把排队的路由 transition 一并提交，坏时序就复现不了 */
function activateMenuItem(item: HTMLElement) {
  item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}

describe('AppSidebar 主动登出（AC-auth-21）', () => {
  let queryClient: QueryClient;
  let committedLocations: string[];
  let meResolve: (value: MeResult) => void;
  let deleteResolve: (value: DeleteResult) => void;

  function LocationRecorder() {
    const location = useLocation();
    const path = `${location.pathname}${location.search}`;
    useEffect(() => {
      if (committedLocations[committedLocations.length - 1] !== path) committedLocations.push(path);
    }, [path]);
    return (
      <div data-testid="committed-location" aria-hidden="true">
        {path}
      </div>
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    committedLocations = [];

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

  async function renderShell() {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/dashboard']}>
            <LocationRecorder />
            <Routes>
              <Route path="/login" element={<div data-testid="login-page">登录页</div>} />
              <Route element={<RequireAuth />}>
                <Route
                  path="/dashboard"
                  element={
                    <div>
                      <div data-testid="dashboard-page">仪表盘</div>
                      <AppSidebar mobileOpen={false} onMobileOpenChange={vi.fn()} />
                    </div>
                  }
                />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>
    );
    // 初始 /api/auth/me 返回管理员
    meResolve({
      data: { data: { user: { id: 1, username: 'admin', role: 'admin' } } },
      error: null,
      response: { status: 200 },
    });
    const user = userEvent.setup();
    const menuTrigger = await view.findAllByTestId('sidebar-user-menu');
    await user.click(menuTrigger[0]);
    return { view, user };
  }

  it('登出全程不得重拉 current-user（守卫不看到未登录）；落点 /login 不带 returnTo', async () => {
    await renderShell();
    expect(screen.getByTestId('dashboard-page')).toBeInTheDocument();
    expect(vi.mocked(client.GET)).toHaveBeenCalledTimes(1); // 初始登录态检查

    activateMenuItem(screen.getByTestId('user-menu-logout'));

    // 微任务 flush：TanStack 执行 mutationFn、DELETE 发出（此刻导航 transition 仍未提交）
    await flushMicro();
    expect(vi.mocked(client.DELETE)).toHaveBeenCalledWith('/api/auth/session');

    deleteResolve({ data: null, error: null, response: { status: 200 } });
    await flushMicro();

    // 旧代码在这里 clear → current-user 重新拉取 → 401 → 守卫抢先重定向
    meResolve({ data: null, error: null, response: { status: 401 } });
    await flushMicro();
    await act(async () => {}); // 统一 flush 渲染与导航 transition
    await flushMicro();

    // 铁断言一：全程只有初始那一次 /api/auth/me，登出不得触发重拉
    // （旧代码 clear → refetch，GET 被调两次 → 红）
    expect(vi.mocked(client.GET)).toHaveBeenCalledTimes(1);
    // 铁断言二：current-user 被标记失效（重新登录 / 登录页挂载时会拿到未登录）
    // （旧代码 clear 掉了查询，没有失效标记 → 红）
    expect(queryClient.getQueryState(['auth', 'me'])?.isInvalidated).toBe(true);
    expect(screen.getByTestId('committed-location')).toHaveTextContent(/^\/login$/);
    expect(committedLocations.join(' ')).not.toContain('returnTo');
  });

  it('登出会向服务器发出 DELETE /api/auth/session', async () => {
    await renderShell();
    activateMenuItem(screen.getByTestId('user-menu-logout'));
    await flushMicro();
    deleteResolve({ data: null, error: null, response: { status: 200 } });
    await flushMicro();
    expect(vi.mocked(client.DELETE)).toHaveBeenCalledWith('/api/auth/session');
  });

  it('登出后 current-user 被标记失效，登录页挂载会重新拉取（不显示上一个账号）', async () => {
    await renderShell();
    activateMenuItem(screen.getByTestId('user-menu-logout'));
    await flushMicro();
    deleteResolve({ data: null, error: null, response: { status: 200 } });
    await flushMicro();
    await act(async () => {});
    await flushMicro();
    expect(screen.getByTestId('committed-location')).toHaveTextContent(/^\/login$/);
    // 数据标记失效：登录页重新挂载观察者时必然重新拉取（stale），不会复用上一个账号的数据
    expect(queryClient.getQueryState(['auth', 'me'])?.isInvalidated).toBe(true);
    // refetchType:'none' 意味着失效本身不触发网络请求
    expect(vi.mocked(client.GET)).toHaveBeenCalledTimes(1);
  });
});
