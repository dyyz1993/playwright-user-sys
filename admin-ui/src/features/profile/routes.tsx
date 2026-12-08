import type { RouteObject } from 'react-router-dom';

export const profileRoutes: RouteObject[] = [
  {
    index: true,
    handle: { title: '个人资料' },
    lazy: async () => ({ Component: (await import('./components/ProfilePage')).default }),
  },
];
