import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { ApiError } from '@/api/errors';
import { useCurrentUser } from '@/api/queries';
import { ErrorState } from '@/components/shared/ErrorState';
import { PageSkeleton } from '@/components/shared/PageSkeleton';
import { homePathFor } from '../utils';

/** 要登录的页面：没登录去登录页并记住原地址；加载中显示骨架；其它失败显示错误态（不把人踢去登录页） */
export function RequireAuth() {
  const { data: user, isSuccess, isPending, error, refetch } = useCurrentUser();
  const location = useLocation();
  if (isPending) return <PageSkeleton testId="auth-loading" />;
  if (isSuccess && user) return <Outlet />;
  const isUnauthenticated = (isSuccess && user === null) || (error instanceof ApiError && error.status === 401);
  if (!isUnauthenticated) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background p-4">
        <ErrorState title="无法确认登录状态" message="请检查网络后重试" onRetry={() => void refetch()} />
      </div>
    );
  }
  const returnTo = `${location.pathname}${location.search}`;
  return <Navigate to={`/login?returnTo=${encodeURIComponent(returnTo)}`} replace />;
}

/** 登录了但不是管理员 → 403 */
export function RequireAdmin() {
  const { data: user, isSuccess } = useCurrentUser();
  if (!isSuccess || !user || user.role !== 'admin') return <Navigate to="/403" replace />;
  return <Outlet />;
}

/** 根路径 `/`：有用户就按角色去自己的首页（管理员 /dashboard、普通用户 /profile），没有用户去登录页 */
export function HomeRedirect() {
  const { data: user, isSuccess } = useCurrentUser();
  if (isSuccess && user) return <Navigate to={homePathFor(user, new URLSearchParams())} replace />;
  return <Navigate to="/login" replace />;
}
