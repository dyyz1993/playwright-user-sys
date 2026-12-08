import { describe, expect, it } from 'vitest';
import { cleanupExpiredSchema, storageListParamsSchema } from '../schemas';

const DAYS_MESSAGE = '天数必须是 1 到 3650 之间的整数';

describe('storageListParamsSchema', () => {
  it('空对象回落到默认值', () => {
    expect(storageListParamsSchema.parse({})).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
      sort: 'totalSize',
      order: 'desc',
    });
  });

  it('解析合法的查询参数并裁剪搜索词空格', () => {
    expect(
      storageListParamsSchema.parse({
        page: '3',
        pageSize: '50',
        q: '  alice  ',
        sort: 'sharedSize',
        order: 'asc',
      })
    ).toEqual({
      page: 3,
      pageSize: 50,
      q: 'alice',
      sort: 'sharedSize',
      order: 'asc',
    });
  });

  it('非法值回落到默认值', () => {
    expect(
      storageListParamsSchema.parse({
        page: '0',
        pageSize: '15',
        sort: 'unknown',
        order: 'sideways',
      })
    ).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
      sort: 'totalSize',
      order: 'desc',
    });
  });

  it('q 超过 200 字符时回落为 undefined', () => {
    const parsed = storageListParamsSchema.parse({ q: 'a'.repeat(201) });
    expect(parsed.q).toBeUndefined();
  });

  it('q 恰好 200 字符时保留', () => {
    const text = 'a'.repeat(200);
    const parsed = storageListParamsSchema.parse({ q: text });
    expect(parsed.q).toBe(text);
  });
});

describe('cleanupExpiredSchema', () => {
  it('1 和 3650 整数合法（含字符串形式）', () => {
    expect(cleanupExpiredSchema.parse({ days: 1 })).toEqual({ days: 1 });
    expect(cleanupExpiredSchema.parse({ days: 3650 })).toEqual({ days: 3650 });
    expect(cleanupExpiredSchema.parse({ days: '30' })).toEqual({ days: 30 });
  });

  it.each([0, -5, 3651, 1.5, '', '   ', 'abc', '0', '3651', '1.5'])('非法值 %s 返回统一错误文案', (invalidDays) => {
    const result = cleanupExpiredSchema.safeParse({ days: invalidDays });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(DAYS_MESSAGE);
    }
  });
});
