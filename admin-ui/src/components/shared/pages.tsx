import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  CircleUserRound,
  LayoutDashboard,
  RotateCw,
  SearchX,
  ShieldBan,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useRouteError } from 'react-router-dom';
import { useCurrentUser } from '@/api/queries';
import { Button } from '@/components/ui/button';
import { reloadPage } from '@/lib/reload';

function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  return new Error(typeof value === 'string' && value ? value : '未知错误');
}

function useHomeTarget() {
  const { data: user } = useCurrentUser();
  const isRegularUser = user?.role === 'user';
  return isRegularUser ? { path: '/profile', label: '前往个人资料' } : { path: '/dashboard', label: '返回仪表盘' };
}

export function ForbiddenPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const primaryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    primaryRef.current?.focus();
  }, []);

  const handleBack = () => {
    if (location.key === 'default') {
      void navigate('/profile', { replace: true });
      return;
    }
    void navigate(-1);
  };

  return (
    <div
      data-testid="forbidden-page"
      className="mx-auto flex min-h-full max-w-[480px] flex-col items-center justify-center px-4 text-center"
    >
      <ShieldBan aria-hidden className="mb-4 h-12 w-12 text-muted-foreground" />
      <h1 className="text-xl font-semibold text-foreground">没有权限</h1>
      <p className="mt-2 text-sm text-muted-foreground">当前账号没有权限访问此页面</p>
      <p className="mt-1 text-sm text-muted-foreground">如需访问这个页面，请联系其他管理员为你开通权限</p>
      <div className="mt-6 flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
        <Button
          ref={primaryRef}
          type="button"
          data-testid="forbidden-go-profile"
          onClick={() => void navigate('/profile')}
        >
          <CircleUserRound aria-hidden className="h-4 w-4" />
          前往个人资料
        </Button>
        <Button type="button" variant="outline" data-testid="forbidden-go-back" onClick={handleBack}>
          <ChevronLeft aria-hidden className="h-4 w-4" />
          返回上一页
        </Button>
      </div>
    </div>
  );
}

export function NotFoundPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const home = useHomeTarget();
  const primaryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    primaryRef.current?.focus();
  }, []);

  const handleBack = () => {
    if (location.key === 'default') {
      void navigate(home.path, { replace: true });
      return;
    }
    void navigate(-1);
  };

  return (
    <div
      data-testid="not-found-page"
      className="mx-auto flex min-h-full max-w-[480px] flex-col items-center justify-center px-4 text-center"
    >
      <SearchX aria-hidden className="mb-4 h-12 w-12 text-muted-foreground" />
      <h1 className="text-xl font-semibold text-foreground">页面不存在</h1>
      <p className="mt-2 text-sm text-muted-foreground">你访问的地址不存在或已被移动</p>
      <code
        data-testid="not-found-path"
        className="mt-2 max-w-full truncate rounded bg-muted px-2.5 py-1 font-mono text-xs text-foreground"
      >
        {location.pathname}
      </code>
      <p className="mt-2 text-sm text-muted-foreground">请检查地址是否正确，或从导航重新进入</p>
      <div className="mt-6 flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
        <Button
          ref={primaryRef}
          type="button"
          data-testid="not-found-go-dashboard"
          onClick={() => void navigate(home.path)}
        >
          <LayoutDashboard aria-hidden className="h-4 w-4" />
          {home.label}
        </Button>
        <Button type="button" variant="outline" data-testid="not-found-go-back" onClick={handleBack}>
          <ChevronLeft aria-hidden className="h-4 w-4" />
          返回上一页
        </Button>
      </div>
    </div>
  );
}

export type RouteErrorPageProps = {
  error: Error;
  onReset: () => void;
};

export function RouteErrorPage({ error, onReset }: RouteErrorPageProps) {
  const navigate = useNavigate();
  const home = useHomeTarget();
  const [expanded, setExpanded] = useState(false);
  const primaryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    primaryRef.current?.focus();
  }, []);

  const errorMessage = error.message?.trim() ? error.message : '未知错误';

  return (
    <div
      data-testid="route-error-page"
      className="flex min-h-dvh w-full flex-col items-center justify-center bg-background px-4 text-center text-foreground"
    >
      <div className="mx-auto flex w-full max-w-[480px] flex-col items-center">
        <TriangleAlert aria-hidden className="mb-4 h-12 w-12 text-warning" />
        <h1 className="text-xl font-semibold">页面加载出错</h1>
        <p className="mt-2 text-sm text-muted-foreground">页面在加载或显示时发生异常，通常由网络波动或系统刚更新引起</p>
        <div className="mt-6 flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <Button ref={primaryRef} type="button" data-testid="route-error-reload" onClick={onReset}>
            <RotateCw aria-hidden className="h-4 w-4" />
            重新加载
          </Button>
          <Button
            type="button"
            variant="outline"
            data-testid="route-error-home"
            onClick={() => void navigate(home.path)}
          >
            <LayoutDashboard aria-hidden className="h-4 w-4" />
            {home.label}
          </Button>
        </div>
        <div className="mt-6 w-full">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="route-error-toggle"
            onClick={() => setExpanded((prev) => !prev)}
          >
            错误详情
            {expanded ? <ChevronUp aria-hidden className="h-4 w-4" /> : <ChevronDown aria-hidden className="h-4 w-4" />}
          </Button>
          {expanded ? (
            <pre
              data-testid="route-error-message"
              className="mt-2 max-h-60 overflow-auto rounded-md border bg-muted p-3 text-left font-mono text-xs text-foreground select-all"
            >
              {errorMessage}
            </pre>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function RouteErrorBoundary() {
  const error = useRouteError();
  return <RouteErrorPage error={toError(error)} onReset={reloadPage} />;
}
