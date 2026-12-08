import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';

type RenderOptions = { route?: string };

/** 包一层路由器和 QueryClient：用到 useSearchParams、useNavigate、useQuery 的组件都能直接渲染。每次调用一个新的 QueryClient，测试之间不串缓存 */
export function renderWithApp(ui: ReactElement, { route = '/' }: RenderOptions = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
  return { ...view, queryClient };
}
