import { createBrowserRouter, redirect, type RouteObject } from 'react-router-dom';
import { ForbiddenPage, NotFoundPage, RouteErrorBoundary } from '@/components/shared/pages';
import { HomeRedirect, RequireAdmin, RequireAuth, authRoutes } from '@/features/auth';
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
import { AppShell } from '@/layouts/AppShell';
import { AuthLayout } from '@/layouts/AuthLayout';

/** 九个管理员页面的路由片段在这里汇总。路由表只有 F-01 能改，页面任务包只替换自己域里的占位文件 */
const adminChildren: RouteObject[] = [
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
];

/**
 * 旧 EJS 后台的书签兼容（01 第 9.1 节，切换任务 F-13 加进来的唯一一批路由）：
 * 旧地址落到新后台对应的列表页，并由列表页的抽屉查询参数直接打开详情。
 * 落点路由自带登录与角色守卫：未登录会先被带去登录页，登录后回到带抽屉参数的列表。
 */
const legacyBookmarkRedirects: RouteObject[] = [
  {
    path: '/users/:id/edit',
    errorElement: <RouteErrorBoundary />,
    loader: ({ params }) => redirect(`/users?user=${encodeURIComponent(params.id ?? '')}`),
  },
  {
    path: '/sessions/:id',
    errorElement: <RouteErrorBoundary />,
    loader: ({ params }) => redirect(`/sessions?session=${encodeURIComponent(params.id ?? '')}`),
  },
  {
    path: '/machines/:id',
    errorElement: <RouteErrorBoundary />,
    loader: ({ params }) => redirect(`/machines?machine=${encodeURIComponent(params.id ?? '')}`),
  },
];

const appRoutes: RouteObject[] = [
  { path: '/login', element: <AuthLayout />, errorElement: <RouteErrorBoundary />, children: authRoutes },
  ...legacyBookmarkRedirects,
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
