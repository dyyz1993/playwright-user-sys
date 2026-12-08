import { describe, expect, it } from 'vitest';
import { creditListParamsSchema } from '../schemas';

describe('creditListParamsSchema', () => {
  it('空对象解析为全部默认值', () => {
    const parsed = creditListParamsSchema.parse({});
    expect(parsed).toEqual({
      page: 1,
      pageSize: 20,
      userId: undefined,
      action: undefined,
      dateRange: 'all',
      startDate: undefined,
      endDate: undefined,
      sort: 'created_at',
      order: 'desc',
    });
  });

  it('字符串数字正确转换为数字并保留合法枚举与日期', () => {
    const parsed = creditListParamsSchema.parse({
      page: '3',
      pageSize: '50',
      userId: '42',
      action: 'use',
      dateRange: 'custom',
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      sort: 'created_at',
      order: 'asc',
    });

    expect(parsed).toEqual({
      page: 3,
      pageSize: 50,
      userId: 42,
      action: 'use',
      dateRange: 'custom',
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      sort: 'created_at',
      order: 'asc',
    });
  });

  it('支持全部合法的 pageSize、action 与 dateRange 取值', () => {
    for (const pageSize of [10, 20, 50, 100]) {
      expect(creditListParamsSchema.parse({ pageSize: String(pageSize) }).pageSize).toBe(pageSize);
    }
    for (const action of ['recharge', 'use', 'refund']) {
      expect(creditListParamsSchema.parse({ action }).action).toBe(action);
    }
    for (const dateRange of ['all', 'today', 'yesterday', 'week', 'month', 'custom']) {
      expect(creditListParamsSchema.parse({ dateRange }).dateRange).toBe(dateRange);
    }
  });

  it('非法参数全部静默回落到默认值，不抛出异常', () => {
    const parsed = creditListParamsSchema.parse({
      page: '-1',
      pageSize: '33',
      userId: 'abc',
      action: 'foo',
      dateRange: 'xxx',
      startDate: '2026-13-40',
      endDate: '2026-02-30',
      sort: 'amount',
      order: 'sideways',
    });

    expect(parsed).toEqual({
      page: 1,
      pageSize: 20,
      userId: undefined,
      action: undefined,
      dateRange: 'all',
      startDate: undefined,
      endDate: undefined,
      sort: 'created_at',
      order: 'desc',
    });
  });

  it('零或负数的 userId、小数页码、非 YYYY-MM-DD 日期都会回落', () => {
    const parsed = creditListParamsSchema.parse({
      page: '1.5',
      userId: '0',
      startDate: '2026/12/01',
      endDate: '',
    });

    expect(parsed.page).toBe(1);
    expect(parsed.userId).toBeUndefined();
    expect(parsed.startDate).toBeUndefined();
    expect(parsed.endDate).toBeUndefined();
  });
});
