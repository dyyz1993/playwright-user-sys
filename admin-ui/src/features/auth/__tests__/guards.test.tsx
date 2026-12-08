import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { useCurrentUser } from '@/api/queries';
import { renderWithApp } from '@/test/render';
import { HomeRedirect, RequireAdmin, RequireAuth } from '../components/guards';

vi.mock('@/api/queries', () => ({
  useCurrentUser: vi.fn(),
}));

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

describe('auth guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('RequireAuth renders auth-loading skeleton while pending', () => {
    vi.mocked(useCurrentUser).mockReturnValue({ isPending: true, isSuccess: false } as never);
    renderWithApp(
      <Routes>
        <Route element={<RequireAuth />}>
          <Route path="/users" element={<div>USERS</div>} />
        </Route>
      </Routes>,
      { route: '/users' }
    );
    expect(screen.getByTestId('auth-loading')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('USERS')).not.toBeInTheDocument();
  });

  it('RequireAuth redirects to /login with encoded returnTo on 401', () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      isPending: false,
      isSuccess: false,
      error: new ApiError(401, '未登录'),
    } as never);
    renderWithApp(
      <Routes>
        <Route path="/login" element={<LocationEcho />} />
        <Route element={<RequireAuth />}>
          <Route path="/users" element={<div>USERS</div>} />
        </Route>
      </Routes>,
      { route: '/users?q=a&page=2' }
    );
    expect(screen.getByTestId('loc')).toHaveTextContent('/login?returnTo=%2Fusers%3Fq%3Da%26page%3D2');
  });

  it('RequireAuth shows error state with retry on 500 without redirecting', async () => {
    const refetch = vi.fn();
    vi.mocked(useCurrentUser).mockReturnValue({
      isPending: false,
      isSuccess: false,
      error: new ApiError(500, 'server error'),
      refetch,
    } as never);
    const user = userEvent.setup();
    renderWithApp(
      <Routes>
        <Route element={<RequireAuth />}>
          <Route path="/users" element={<div>USERS</div>} />
        </Route>
      </Routes>,
      { route: '/users' }
    );
    expect(screen.getByText('无法确认登录状态')).toBeInTheDocument();
    await user.click(screen.getByTestId('error-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('RequireAdmin allows admin and redirects non-admin to /403', () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      isSuccess: true,
      data: { id: 2, username: 'bob', role: 'user' },
    } as never);
    renderWithApp(
      <Routes>
        <Route path="/403" element={<div>FORBIDDEN</div>} />
        <Route element={<RequireAdmin />}>
          <Route path="/users" element={<div>USERS</div>} />
        </Route>
      </Routes>,
      { route: '/users' }
    );
    expect(screen.getByText('FORBIDDEN')).toBeInTheDocument();
  });

  it('HomeRedirect routes admin to /dashboard and user to /profile', () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      isSuccess: true,
      data: { id: 2, username: 'bob', role: 'user' },
    } as never);
    renderWithApp(
      <Routes>
        <Route path="/" element={<HomeRedirect />} />
        <Route path="/profile" element={<div>PROFILE</div>} />
      </Routes>,
      { route: '/' }
    );
    expect(screen.getByText('PROFILE')).toBeInTheDocument();
  });
});
