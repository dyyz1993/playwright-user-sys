import type { RouteObject } from 'react-router-dom';

export const logRoutes: RouteObject[] = [
  {
    path: 'logs',
    handle: { title: '操作日志' },
    lazy: async () => ({ Component: (await import('./components/LogsPage')).default }),
  },
];
