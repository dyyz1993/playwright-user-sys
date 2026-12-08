import type { RouteObject } from 'react-router-dom';

export const creditRoutes: RouteObject[] = [
  {
    path: 'credits',
    handle: { title: '积分明细' },
    lazy: async () => ({ Component: (await import('./components/CreditsPage')).default }),
  },
];
