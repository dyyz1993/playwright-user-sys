import type { RouteObject } from 'react-router-dom';

export const userRoutes: RouteObject[] = [
  {
    path: 'users',
    handle: { title: '用户管理' },
    lazy: async () => ({ Component: (await import('./components/UsersPage')).default }),
  },
];
