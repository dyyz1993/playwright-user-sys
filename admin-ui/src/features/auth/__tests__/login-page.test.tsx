import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { useCurrentUser } from '@/api/queries';
import LoginPage from '../components/LoginPage';

/**
 * AC-auth-21 的配套修复：登出后 current-user 查询被标记失效并重新验证（isFetching），
 * 此时 LoginPage 还能读到失效标记前的旧缓存数据。自动跳转必须等重新验证结束，
 * 否则会把人弹回受保护页 → 守卫重新拉取拿到 401 → 抢在 /login 落地前带上 returnTo 重定向。
 */
vi.mock('@/api/queries', () => ({
  useCurrentUser: vi.fn(),
}));

function renderLoginPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('LoginPage 自动跳转（AC-auth-21）', () => {
  it('缓存里有旧数据但正在重新验证（isFetching）时，不自动弹回受保护页', () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      data: { id: 1, username: 'admin', role: 'admin' },
      isSuccess: true,
      isPending: false,
      isFetching: true,
    } as never);

    renderLoginPage();

    // 旧代码：isSuccess && user 立即 <Navigate> 弹回 dashboard，登录表单不出现 → 红
    // 新代码：等重新验证结束，先显示登录表单
    expect(screen.getByTestId('login-card')).toBeInTheDocument();
    expect(screen.getByTestId('login-username')).toBeInTheDocument();
  });

  it('重新验证完成且确认已登录（isFetching=false）时，仍然自动跳转到首页', () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      data: { id: 1, username: 'admin', role: 'admin' },
      isSuccess: true,
      isPending: false,
      isFetching: false,
    } as never);

    renderLoginPage();

    // 已确认登录：跳走，登录表单不渲染
    expect(screen.queryByTestId('login-card')).not.toBeInTheDocument();
  });
});
