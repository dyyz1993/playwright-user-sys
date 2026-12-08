import type { RouteObject } from 'react-router-dom';

export const playgroundRoutes: RouteObject[] = [
  {
    path: 'playground',
    handle: { title: 'API Playground' },
    lazy: async () => ({ Component: (await import('./components/PlaygroundPage')).default }),
  },
];
