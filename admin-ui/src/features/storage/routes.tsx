import type { RouteObject } from 'react-router-dom';

export const storageRoutes: RouteObject[] = [
  {
    path: 'storage',
    handle: { title: '存储管理' },
    lazy: async () => ({ Component: (await import('./components/StoragePage')).default }),
  },
];
