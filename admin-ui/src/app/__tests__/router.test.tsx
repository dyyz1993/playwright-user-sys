import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { RouterProvider, createBrowserRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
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

  it('十个业务域占位路由均能懒加载并渲染开发中提示', async () => {
    const allRoutes = [
      ...dashboardRoutes,
      ...userRoutes,
      ...sessionRoutes,
      ...machineRoutes,
      ...logRoutes,
      ...creditRoutes,
      ...storageRoutes,
      ...fileRoutes,
      ...playgroundRoutes,
      ...profileRoutes,
    ];
    for (const route of allRoutes) {
      if (typeof route.lazy !== 'function') continue;
      const loaded = await route.lazy();
      const Comp = loaded.Component;
      expect(Comp).toBeTypeOf('function');
      if (Comp) {
        const { unmount } = render(<Comp />);
        expect(screen.getByText(/开发中/)).toBeInTheDocument();
        unmount();
      }
    }
  });
});
