import { createBrowserRouter, type RouteObject } from 'react-router-dom';
import { ForbiddenPage, NotFoundPage, RouteErrorBoundary } from '@/components/shared/pages';
import { HomeRedirect, RequireAdmin, RequireAuth, authRoutes } from '@/features/auth';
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
import { AppShell } from '@/layouts/AppShell';
import { AuthLayout } from '@/layouts/AuthLayout';

/** 九个管理员页面的路由片段在这里汇总。路由表只有 F-01 能改，页面任务包只替换自己域里的占位文件 */
const adminChildren: RouteObject[] = [
  ...dashboardRoutes,
  ...userRoutes,
  ...sessionRoutes,
  ...machineRoutes,
  ...logRoutes,
  ...creditRoutes,
  ...storageRoutes,
  ...fileRoutes,
  ...playgroundRoutes,
];

const appRoutes: RouteObject[] = [
  { path: '/login', element: <AuthLayout />, errorElement: <RouteErrorBoundary />, children: authRoutes },
  {
    element: <RequireAuth />,
    errorElement: <RouteErrorBoundary />,
    children: [
      { path: '/', element: <HomeRedirect /> },
      {
        element: <AppShell />,
        errorElement: <RouteErrorBoundary />,
        children: [
          { path: 'profile', children: profileRoutes },
          { path: '/403', element: <ForbiddenPage />, handle: { title: '没有权限' } },
          { element: <RequireAdmin />, children: adminChildren },
          { path: '*', element: <NotFoundPage />, handle: { title: '页面不存在' } },
        ],
      },
    ],
  },
];

export function createAppRouter(basename: string) {
  return createBrowserRouter(appRoutes, { basename });
}
