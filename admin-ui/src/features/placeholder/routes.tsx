import type { RouteObject } from 'react-router-dom';

export const placeholderRoutes: RouteObject[] = [
  {
    index: true,
    handle: { title: '脚手架就绪' },
    lazy: async () => ({ Component: (await import('./components/PlaceholderPage')).default }),
  },
  {
    path: '*',
    handle: { title: '页面不存在' },
    lazy: async () => ({ Component: (await import('./components/PlaceholderNotFoundPage')).default }),
  },
];
