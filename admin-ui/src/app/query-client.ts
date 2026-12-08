import { QueryCache, QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/api/errors';

// 401 的处理由 App 注入，避免这里依赖路由器造成循环引用
let onUnauthorized: (() => void) | undefined;
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

function isTerminal(error: unknown): boolean {
  return error instanceof ApiError && [400, 401, 403, 404, 409].includes(error.status);
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => !isTerminal(error) && failureCount < 2,
    },
    mutations: { retry: false },
  },
  queryCache: new QueryCache({
    onError: (error) => {
      if (error instanceof ApiError && error.status === 401) {
        queryClient.clear();
        onUnauthorized?.();
      }
    },
  }),
});
