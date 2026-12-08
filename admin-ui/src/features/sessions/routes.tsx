import type { RouteObject } from 'react-router-dom';

export const sessionRoutes: RouteObject[] = [
  {
    path: 'sessions',
    handle: { title: '会话管理' },
    lazy: async () => ({ Component: (await import('./components/SessionsPage')).default }),
  },
];
