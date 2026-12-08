import type { RouteObject } from 'react-router-dom';

export const fileRoutes: RouteObject[] = [
  {
    path: 'files',
    handle: { title: '文件管理' },
    lazy: async () => ({ Component: (await import('./components/FilesPage')).default }),
  },
];
