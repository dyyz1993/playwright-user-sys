import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getSessionsPageData } from '../../../controllers/admin/sessions-page.controller.js';
import { adminSessionsPageQuerySchema } from '../../../schemas/admin-pages.schema.js';

/**
 * 会话页 controller：page / limit / userId 由 schema 转成带边界的数字，
 * 这里确认 controller 拿到的是数字而不是 NaN，并且默认值（1 / 10）没变。
 */

const mockPaginateSorted = vi.hoisted(() => vi.fn());
vi.mock('../../../models/session/index.js', () => ({
  SessionModel: { paginateSorted: mockPaginateSorted },
}));
const mockListUsers = vi.hoisted(() => vi.fn());
vi.mock('../../../services/user.service.js', () => ({
  listUsers: mockListUsers,
}));
vi.mock('../../../config/env.js', () => ({ env: {} }));

async function call(rawQuery: Record<string, unknown>) {
  const query = adminSessionsPageQuerySchema.parse(rawQuery);
  return getSessionsPageData(query);
}

describe('getSessionsPageData + adminSessionsPageQuerySchema', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPaginateSorted.mockResolvedValue({ items: [], total: 0, totalPages: 0 });
    mockListUsers.mockResolvedValue({ items: [] });
  });

  it('不传分页参数 → page=1 limit=10（原默认值）', async () => {
    const data = await call({});
    expect(mockPaginateSorted).toHaveBeenCalledWith(1, 10, { sort: 'created_at', order: 'desc', filters: {} });
    expect(data.page).toBe(1);
    expect(data.limit).toBe(10);
  });

  it('已知坏样本：page=abc limit=abc → 以前是 NaN 进 SQL，现在 schema 拒绝', async () => {
    await expect(call({ page: 'abc', limit: 'abc' })).rejects.toThrow();
    expect(mockPaginateSorted).not.toHaveBeenCalled();
  });

  it('limit 夹紧到 1..100，page 小于 1 回到 1', async () => {
    const data = await call({ page: '-5', limit: '9999' });
    expect(data.page).toBe(1);
    expect(data.limit).toBe(100);
  });

  it('已知坏样本：userId 不是数字 → schema 直接拒绝，不进 SQL（以前是 NaN）', async () => {
    await expect(call({ userId: 'abc' })).rejects.toThrow();
    await expect(call({ userId: '1 OR 1=1' })).rejects.toThrow();
    expect(mockPaginateSorted).not.toHaveBeenCalled();
  });

  it('合法 userId → 转成数字过滤', async () => {
    const data = await call({ userId: '42', status: 'ended', sort: 'duration', order: 'asc' });
    expect(mockPaginateSorted).toHaveBeenCalledWith(1, 10, {
      sort: 'duration',
      order: 'asc',
      filters: { status: 'ended', userId: 42 },
    });
    expect(data.filters).toMatchObject({ status: 'ended', userId: 42, sort: 'duration', order: 'asc' });
  });

  it('已知坏样本：startDate 不是日期 → schema 拒绝（以前是 Invalid Date 进 SQL）', async () => {
    await expect(call({ startDate: 'not-a-date' })).rejects.toThrow();
    await call({ startDate: '2026-12-01', endDate: '2026-12-05' });
    const options = mockPaginateSorted.mock.calls.at(-1)?.[2] as { filters: { startDate: Date; endDate: Date } };
    expect(options.filters.startDate instanceof Date).toBe(true);
    expect(Number.isNaN(options.filters.endDate.getTime())).toBe(false);
  });
});
