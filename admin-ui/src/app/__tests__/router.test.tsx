import { cleanup, render, screen } from '@testing-library/react';
import { RouterProvider, createBrowserRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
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

describe('占位路由（createAppRouter）', () => {
  it('访问 / 显示「脚手架就绪」', async () => {
    window.history.pushState({}, '', '/');
    const router = createAppRouter('/');
    render(<RouterProvider router={router} />);
    expect(await screen.findByText('脚手架就绪')).toBeInTheDocument();
  });

  it('其它地址显示 404', async () => {
    window.history.pushState({}, '', '/no-such-page');
    const router = createAppRouter('/');
    render(<RouterProvider router={router} />);
    expect(await screen.findByText('页面不存在（404）')).toBeInTheDocument();
  });
});
