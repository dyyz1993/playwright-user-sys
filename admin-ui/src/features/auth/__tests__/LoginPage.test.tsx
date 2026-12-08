import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { useCurrentUser } from '@/api/queries';
import { renderWithApp } from '@/test/render';
import { useLogin } from '../api';
import LoginPage from '../components/LoginPage';

vi.mock('@/api/queries', () => ({
  useCurrentUser: vi.fn(),
}));

vi.mock('../api', () => ({
  useLogin: vi.fn(),
}));

describe('LoginPage', () => {
  const mutateAsync = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useCurrentUser).mockReturnValue({
      data: undefined,
      isSuccess: false,
      isPending: false,
      error: new ApiError(401, '未登录'),
    } as never);
    vi.mocked(useLogin).mockReturnValue({
      mutateAsync,
      isPending: false,
    } as never);
  });

  it('renders login form, footer with current year, and no remember-me checkbox', () => {
    renderWithApp(<LoginPage />, { route: '/login' });
    expect(screen.getByTestId('login-card')).toBeInTheDocument();
    expect(screen.getByText('Playwright 用户管理系统')).toBeInTheDocument();
    expect(screen.getByText('管理后台')).toBeInTheDocument();
    expect(screen.queryByText('记住我')).not.toBeInTheDocument();

    const footer = screen.getByTestId('login-footer');
    const year = new Date().getFullYear();
    expect(footer).toHaveTextContent(`© ${year} Playwright 用户管理系统. 保留所有权利.`);
    expect(footer.tagName).toBe('P');
    expect(footer.className).toContain('text-neutral-text');
    expect(footer.className).not.toContain('text-muted-foreground');
  });

  it('renders login-skeleton and footer while checking auth state', () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      data: undefined,
      isSuccess: false,
      isPending: true,
    } as never);
    renderWithApp(<LoginPage />, { route: '/login' });
    expect(screen.getByTestId('login-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('login-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('login-footer')).toBeInTheDocument();
  });

  it('redirects authenticated admin to /dashboard and regular user to /profile', () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      data: { id: 1, username: 'admin', role: 'admin' },
      isSuccess: true,
      isPending: false,
    } as never);
    renderWithApp(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/dashboard" element={<div>DASHBOARD</div>} />
      </Routes>,
      { route: '/login' }
    );
    expect(screen.getByText('DASHBOARD')).toBeInTheDocument();
  });

  it('redirects regular user to /profile even with admin returnTo', () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      data: { id: 2, username: 'bob', role: 'user' },
      isSuccess: true,
      isPending: false,
    } as never);
    renderWithApp(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/profile" element={<div>PROFILE</div>} />
      </Routes>,
      { route: '/login?returnTo=%2Fusers' }
    );
    expect(screen.getByText('PROFILE')).toBeInTheDocument();
  });

  it('shows validation errors on empty submit and does not call mutateAsync', async () => {
    const user = userEvent.setup();
    renderWithApp(<LoginPage />, { route: '/login' });
    await user.click(screen.getByTestId('login-submit'));
    expect(await screen.findByText('请输入用户名')).toBeInTheDocument();
    expect(screen.getByText('请输入密码')).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('handles 401 by showing error and clearing password', async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValueOnce(new ApiError(401, '用户名或密码错误'));
    renderWithApp(<LoginPage />, { route: '/login' });

    await user.type(screen.getByTestId('login-username'), 'admin');
    await user.type(screen.getByTestId('login-password'), 'wrong');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-error')).toHaveTextContent('用户名或密码错误');
    expect(screen.getByTestId('login-password')).toHaveValue('');
    expect(screen.getByTestId('login-username')).toHaveValue('admin');
  });

  it('handles 429 with rate limit message and keeps password', async () => {
    const user = userEvent.setup();
    mutateAsync.mockRejectedValueOnce(new ApiError(429, 'too many'));
    renderWithApp(<LoginPage />, { route: '/login' });

    await user.type(screen.getByTestId('login-username'), 'admin');
    await user.type(screen.getByTestId('login-password'), 'secret123');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-error')).toHaveTextContent('登录尝试过于频繁，请 1 分钟后再试');
    expect(screen.getByTestId('login-password')).toHaveValue('secret123');
  });

  it('toggles password visibility', async () => {
    const user = userEvent.setup();
    renderWithApp(<LoginPage />, { route: '/login' });
    const pwd = screen.getByTestId('login-password');
    const toggle = screen.getByTestId('login-password-toggle');

    expect(pwd).toHaveAttribute('type', 'password');
    await user.click(toggle);
    await waitFor(() => expect(pwd).toHaveAttribute('type', 'text'));
    expect(toggle).toHaveAttribute('aria-label', '隐藏密码');
  });
});
