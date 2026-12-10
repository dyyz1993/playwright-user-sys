import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createBrowserRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { cloudRoutes } from '@/features/cloud';
import { creditRoutes } from '@/features/credits';
import { dashboardRoutes } from '@/features/dashboard';
import { fileRoutes } from '@/features/files';
import { logRoutes } from '@/features/logs';
import { machineRoutes } from '@/features/machines';
import { playgroundRoutes } from '@/features/playground';
import { profileRoutes } from '@/features/profile';
import { sessionRoutes } from '@/features/sessions';
import { storageRoutes } from '@/features/storage';
import { userRoutes } from '@/features/users';
import { createAppRouter } from '@/router';

function Probe() {
  const location = useLocation();
  return <span data-testid="probe-path">{location.pathname}</span>;
}

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('react-router 锁定版本的 basename 行为', () => {
  it('basename 是 /console/ 时：路由组件里 useLocation().pathname 不带前缀，router.state.location.pathname 带前缀', () => {
    window.history.pushState({}, '', '/console/users');
    const router = createBrowserRouter([{ path: 'users', element: <Probe /> }], { basename: '/console/' });
    render(<RouterProvider router={router} />);
    expect(screen.getByTestId('probe-path')).toHaveTextContent('/users');
    expect(router.state.location.pathname).toBe('/console/users');
  });
});

describe('正式路由（createAppRouter）', () => {
  it('访问 /login 渲染登录外壳与加载骨架', async () => {
    window.history.pushState({}, '', '/login');
    const router = createAppRouter('/');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    );
    expect(await screen.findByText('管理后台')).toBeInTheDocument();
  });

  // 各业务域的页面由各自的页面任务包实现：这里只验证每个域都登记了一条懒加载路由、
  // 且能加载出一个组件（占位页或真实页都算过）。不渲染页面本身——真实页面需要 Provider、
  // 路由器和接口数据，断言「开发中」占位文案会让每个页面任务包的 CI 必红。
  it('十个业务域各登记一条懒加载路由，且都能加载出页面组件', async () => {
    const allRoutes = [
      ...dashboardRoutes,
      ...userRoutes,
      ...sessionRoutes,
      ...machineRoutes,
      ...cloudRoutes,
      ...logRoutes,
      ...creditRoutes,
      ...storageRoutes,
      ...fileRoutes,
      ...playgroundRoutes,
      ...profileRoutes,
    ];
    const routePaths: string[] = [];
    for (const route of allRoutes) {
      if (typeof route.lazy !== 'function') continue;
      routePaths.push(route.path ?? '');
      const loaded = await route.lazy();
      const Comp = loaded.Component;
      expect(Comp, `域 ${route.path ?? '(无路径)'} 的懒加载没有返回组件`).toBeTypeOf('function');
    }
    // 十一个域一条不少，路径各不相同
    expect(new Set(routePaths).size).toBe(11);
  });
});

describe('旧 EJS 后台的书签兼容跳转（F-13）', () => {
  function renderAt(path: string) {
    window.history.pushState({}, '', path);
    const router = createAppRouter('/');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    );
    return router;
  }

  it.each([
    ['/users/123/edit', '/users', '?user=123'],
    ['/users/9/edit', '/users', '?user=9'],
    ['/sessions/550e8400-e29b-41d4-a716-446655440000', '/sessions', '?session=550e8400-e29b-41d4-a716-446655440000'],
    ['/machines/machine-1', '/machines', '?machine=machine-1'],
  ])('旧地址 %s 落到 %s%s（详情抽屉的查询参数）', async (from, toPath, toSearch) => {
    const router = renderAt(from);
    await waitFor(() => expect(router.state.location.pathname).toBe(toPath));
    expect(router.state.location.search).toBe(toSearch);
  });
});
