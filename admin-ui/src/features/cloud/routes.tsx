import type { RouteObject } from 'react-router-dom';

export const cloudRoutes: RouteObject[] = [
  {
    path: 'cloud',
    handle: { title: '云端浏览器' },
    lazy: async () => ({ Component: (await import('./components/CloudPage')).default }),
  },
];
