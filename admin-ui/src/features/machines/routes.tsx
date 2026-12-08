import type { RouteObject } from 'react-router-dom';

export const machineRoutes: RouteObject[] = [
  {
    path: 'machines',
    handle: { title: '机器管理' },
    lazy: async () => ({ Component: (await import('./components/MachinesPage')).default }),
  },
];
