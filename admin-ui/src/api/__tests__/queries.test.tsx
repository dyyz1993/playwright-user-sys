import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../client';
import { useCurrentUser, useLogout, useRuntimeConfig } from '../queries';

vi.mock('../client', () => ({
  client: {
    GET: vi.fn(),
    DELETE: vi.fn(),
  },
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    queryClient,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  };
}

describe('api/queries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('useCurrentUser strips api_key from the returned user', async () => {
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          user: {
            id: 1,
            username: 'admin',
            email: 'admin@example.com',
            role: 'admin',
            status: 'active',
            credits: 1000,
            api_key: 'sk-secret-key-must-not-leak',
            created_at: '2026-01-01T00:00:00Z',
          },
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useCurrentUser(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toMatchObject({ id: 1, username: 'admin', role: 'admin' });
    expect('api_key' in (result.current.data ?? {})).toBe(false);
  });

  it('useRuntimeConfig fetches /api/config', async () => {
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          adminUiBasePath: '/console/',
          version: '1.0.0',
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useRuntimeConfig(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toMatchObject({ version: '1.0.0' });
  });

  it('useLogout calls DELETE /api/auth/session and leaves cache clearing to the caller', async () => {
    vi.mocked(client.DELETE).mockResolvedValueOnce({
      data: { success: true, data: null },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const { queryClient, wrapper } = createWrapper();
    queryClient.setQueryData(['auth', 'me'], { id: 1, username: 'admin', role: 'admin' });

    const { result } = renderHook(() => useLogout(), { wrapper });
    await result.current.mutateAsync();

    expect(client.DELETE).toHaveBeenCalledWith('/api/auth/session');
    // 清缓存不在 hook 里做（见 queries.ts useLogout 的注释）：时机由调用方（侧栏卸载）决定，
    // 否则守卫会在导航落地前抢先重定向到 /login?returnTo=…
    expect(queryClient.getQueryData(['auth', 'me'])).toEqual({ id: 1, username: 'admin', role: 'admin' });
  });
});
