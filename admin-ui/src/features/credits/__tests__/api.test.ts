import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { ApiError } from '@/api/errors';
import { lookupUser, searchUsers, useCreditHistoryList } from '../api';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
  },
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

describe('credits api', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('searchUsers', () => {
    it('空关键字或纯空白时不带 search 参数，固定 page=1、limit=20、sort=username、order=asc 并原样传 signal', async () => {
      const mockGet = vi.mocked(client.GET);
      mockGet.mockResolvedValue({
        data: {
          success: true,
          data: {
            items: [
              {
                id: 1,
                username: 'alice',
                email: 'alice@example.com',
                role: 'user',
                status: 'active',
                credits: 1200,
                created_at: '2026-12-01T00:00:00.000Z',
                has_api_key: true,
              },
            ],
            total: 1,
            page: 1,
            limit: 20,
            totalPages: 1,
          },
        },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never);

      const controller = new AbortController();
      const result = await searchUsers('   ', controller.signal);

      expect(mockGet).toHaveBeenCalledWith('/api/admin/users', {
        params: {
          query: {
            page: '1',
            limit: '20',
            sort: 'username',
            order: 'asc',
          },
        },
        signal: controller.signal,
      });
      expect(result).toEqual([{ id: 1, username: 'alice', credits: 1200 }]);
    });

    it('非空关键字去掉首尾空格后带 search 参数，接口失败抛出 ApiError', async () => {
      const mockGet = vi.mocked(client.GET);
      mockGet.mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            items: [
              {
                id: 42,
                username: 'alice',
                email: null,
                role: 'user',
                status: 'active',
                credits: 880,
                created_at: '2026-12-01T00:00:00.000Z',
                has_api_key: false,
              },
            ],
            total: 1,
            page: 1,
            limit: 20,
            totalPages: 1,
          },
        },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never);

      const controller = new AbortController();
      const result = await searchUsers('  alice  ', controller.signal);

      expect(mockGet).toHaveBeenCalledWith('/api/admin/users', {
        params: {
          query: {
            page: '1',
            limit: '20',
            sort: 'username',
            order: 'asc',
            search: 'alice',
          },
        },
        signal: controller.signal,
      });
      expect(result).toEqual([{ id: 42, username: 'alice', credits: 880 }]);

      mockGet.mockResolvedValueOnce({
        data: undefined,
        error: { success: false, error: '搜索用户失败' },
        response: new Response(null, { status: 500 }),
      } as never);

      await expect(searchUsers('alice', controller.signal)).rejects.toThrow(ApiError);
    });
  });

  describe('lookupUser', () => {
    it('成功时返回 id、username、credits，并原样传 signal', async () => {
      const mockGet = vi.mocked(client.GET);
      mockGet.mockResolvedValue({
        data: {
          success: true,
          data: {
            id: 42,
            username: 'alice',
            email: null,
            role: 'user',
            status: 'active',
            credits: 1200,
            webhook_url: null,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never);

      const controller = new AbortController();
      const user = await lookupUser(42, controller.signal);

      expect(mockGet).toHaveBeenCalledWith('/api/admin/users/{id}', {
        params: { path: { id: '42' } },
        signal: controller.signal,
      });
      expect(user).toEqual({ id: 42, username: 'alice', credits: 1200 });
    });

    it('404 返回 null，其它错误抛出 ApiError', async () => {
      const mockGet = vi.mocked(client.GET);
      const controller = new AbortController();

      mockGet.mockResolvedValueOnce({
        data: undefined,
        error: { success: false, error: '用户不存在' },
        response: new Response(null, { status: 404 }),
      } as never);
      await expect(lookupUser(999, controller.signal)).resolves.toBeNull();

      mockGet.mockResolvedValueOnce({
        data: undefined,
        error: { success: false, error: '服务异常' },
        response: new Response(null, { status: 500 }),
      } as never);
      await expect(lookupUser(42, controller.signal)).rejects.toThrow(ApiError);
    });
  });

  describe('useCreditHistoryList', () => {
    it('按映射后的查询参数请求 GET /api/admin/credits/history，enabled=false 时不发请求', async () => {
      const mockGet = vi.mocked(client.GET);
      mockGet.mockResolvedValue({
        data: {
          success: true,
          data: {
            items: [],
            total: 0,
            page: 1,
            limit: 20,
            totalPages: 0,
          },
        },
        error: undefined,
        response: new Response(null, { status: 200 }),
      } as never);

      const wrapper = createWrapper();
      const disabledHook = renderHook(
        () =>
          useCreditHistoryList(
            {
              page: 1,
              pageSize: 20,
              userId: undefined,
              action: undefined,
              dateRange: 'custom',
              startDate: '2026-12-08',
              endDate: '2026-12-07',
              sort: 'created_at',
              order: 'desc',
            },
            { enabled: false }
          ),
        { wrapper }
      );
      expect(disabledHook.result.current.fetchStatus).toBe('idle');
      expect(mockGet).not.toHaveBeenCalled();

      const activeHook = renderHook(
        () =>
          useCreditHistoryList({
            page: 1,
            pageSize: 20,
            userId: 42,
            action: 'use',
            dateRange: 'week',
            startDate: undefined,
            endDate: undefined,
            sort: 'created_at',
            order: 'desc',
          }),
        { wrapper }
      );

      await waitFor(() => expect(activeHook.result.current.isSuccess).toBe(true));
      expect(mockGet).toHaveBeenCalledWith(
        '/api/admin/credits/history',
        expect.objectContaining({
          params: {
            query: {
              page: 1,
              limit: 20,
              userId: 42,
              action: 'use',
              dateRange: 'week',
              sort: 'created_at',
              order: 'desc',
            },
          },
        })
      );
    });
  });
});
