import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCurrentUser } from '@/api/queries';
import { reloadPage } from '@/lib/reload';
import { renderWithApp } from '@/test/render';
import { ForbiddenPage, NotFoundPage, RouteErrorBoundary, RouteErrorPage } from '../pages';

vi.mock('@/api/queries', () => ({
  useCurrentUser: vi.fn(),
}));

vi.mock('@/lib/reload', () => ({
  reloadPage: vi.fn(),
}));

describe('error pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useCurrentUser).mockReturnValue({
      data: { id: 1, username: 'admin', role: 'admin' },
      isSuccess: true,
    } as never);
  });

  it('ForbiddenPage renders copy and navigates to /profile', async () => {
    const user = userEvent.setup();
    renderWithApp(
      <Routes>
        <Route path="/403" element={<ForbiddenPage />} />
        <Route path="/profile" element={<div>PROFILE_PAGE</div>} />
      </Routes>,
      { route: '/403' }
    );
    expect(screen.getByTestId('forbidden-page')).toBeInTheDocument();
    expect(screen.getByText('没有权限')).toBeInTheDocument();
    expect(screen.getByText('当前账号没有权限访问此页面')).toBeInTheDocument();
    await user.click(screen.getByTestId('forbidden-go-profile'));
    expect(screen.getByText('PROFILE_PAGE')).toBeInTheDocument();
  });

  it('NotFoundPage shows pathname and routes admin to /dashboard, user to /profile', async () => {
    const user = userEvent.setup();
    renderWithApp(
      <Routes>
        <Route path="*" element={<NotFoundPage />} />
        <Route path="/dashboard" element={<div>DASHBOARD_PAGE</div>} />
      </Routes>,
      { route: '/missing/path' }
    );
    expect(screen.getByTestId('not-found-path')).toHaveTextContent('/missing/path');
    expect(screen.getByTestId('not-found-go-dashboard')).toHaveTextContent('返回仪表盘');
    await user.click(screen.getByTestId('not-found-go-dashboard'));
    expect(screen.getByText('DASHBOARD_PAGE')).toBeInTheDocument();
  });

  it('NotFoundPage routes regular user to /profile', async () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      data: { id: 2, username: 'bob', role: 'user' },
      isSuccess: true,
    } as never);
    const user = userEvent.setup();
    renderWithApp(
      <Routes>
        <Route path="*" element={<NotFoundPage />} />
        <Route path="/profile" element={<div>PROFILE_PAGE</div>} />
      </Routes>,
      { route: '/missing' }
    );
    expect(screen.getByTestId('not-found-go-dashboard')).toHaveTextContent('前往个人资料');
    await user.click(screen.getByTestId('not-found-go-dashboard'));
    expect(screen.getByText('PROFILE_PAGE')).toBeInTheDocument();
  });

  it('RouteErrorPage calls onReset, toggles error details, and handles empty message', async () => {
    const onReset = vi.fn();
    const user = userEvent.setup();
    renderWithApp(
      <Routes>
        <Route path="/" element={<RouteErrorPage error={new Error('boom')} onReset={onReset} />} />
        <Route path="/dashboard" element={<div>DASHBOARD_PAGE</div>} />
      </Routes>
    );
    expect(screen.getByText('页面加载出错')).toBeInTheDocument();
    await user.click(screen.getByTestId('route-error-reload'));
    expect(onReset).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('route-error-toggle'));
    expect(screen.getByTestId('route-error-message')).toHaveTextContent('boom');
  });

  it('RouteErrorPage falls back to 未知错误 when error message is empty', async () => {
    const user = userEvent.setup();
    renderWithApp(<RouteErrorPage error={new Error('')} onReset={vi.fn()} />);
    await user.click(screen.getByTestId('route-error-toggle'));
    expect(screen.getByTestId('route-error-message')).toHaveTextContent('未知错误');
  });

  it('RouteErrorBoundary catches loader error and reloads page on click', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    const router = createMemoryRouter(
      [
        {
          path: '/',
          loader: () => {
            throw new Error('loader failed');
          },
          element: <div>OK</div>,
          errorElement: <RouteErrorBoundary />,
        },
      ],
      { initialEntries: ['/'] }
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    );

    expect(await screen.findByTestId('route-error-page')).toBeInTheDocument();
    await user.click(screen.getByTestId('route-error-reload'));
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });
});
