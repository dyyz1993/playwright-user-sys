import type { RouteObject } from 'react-router-dom';

export const dashboardRoutes: RouteObject[] = [
  {
    path: 'dashboard',
    handle: { title: '仪表盘' },
    lazy: async () => ({ Component: (await import('./components/DashboardPage')).default }),
  },
];
