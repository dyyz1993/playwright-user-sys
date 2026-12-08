import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../client';
import { searchMachines, searchUsers } from '../search';

vi.mock('../client', () => ({
  client: {
    GET: vi.fn(),
  },
}));

describe('api/search', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('searchUsers queries /api/admin/users with search and limit=8', async () => {
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          items: [
            { id: 1, username: 'alice', email: 'a@example.com' },
            { id: 2, username: 'alex', email: 'b@example.com' },
          ],
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const controller = new AbortController();
    const res = await searchUsers('al', controller.signal);
    expect(client.GET).toHaveBeenCalledWith('/api/admin/users', {
      params: { query: { search: 'al', limit: '8' } },
      signal: controller.signal,
    });
    expect(res).toEqual([
      { id: 1, username: 'alice' },
      { id: 2, username: 'alex' },
    ]);
  });

  it('searchMachines queries /api/admin/machines with search', async () => {
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          items: [{ id: 'm-1', hostname: 'node-01', ip: '10.0.0.1', status: 'online' }],
        },
      },
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);

    const controller = new AbortController();
    const res = await searchMachines('node', controller.signal);
    expect(client.GET).toHaveBeenCalledWith('/api/admin/machines', {
      params: { query: { search: 'node' } },
      signal: controller.signal,
    });
    expect(res).toEqual([{ id: 'm-1', hostname: 'node-01', ip: '10.0.0.1' }]);
  });
});
