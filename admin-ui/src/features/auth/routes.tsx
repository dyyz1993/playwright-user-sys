import type { RouteObject } from 'react-router-dom';

export const authRoutes: RouteObject[] = [
  {
    index: true,
    handle: { title: '登录' },
    lazy: async () => ({ Component: (await import('./components/LoginPage')).default }),
  },
];
