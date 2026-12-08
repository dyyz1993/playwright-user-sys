// src/router.tsx（F-00 占位版）：只有占位首页和 404，不引用 F-01 才有的共享组件。
// 路由表只改两次：本任务交占位版，地基任务（F-01）换成正式版。
import { createBrowserRouter, type RouteObject } from 'react-router-dom';
import { placeholderRoutes } from '@/features/placeholder';

const appRoutes: RouteObject[] = [...placeholderRoutes];

export function createAppRouter(basename: string) {
  return createBrowserRouter(appRoutes, { basename });
}
