import { describe, expect, it } from 'vitest';
import { logListParamsSchema } from '../schemas';

describe('logListParamsSchema', () => {
  it('parses empty object into defaults', () => {
    expect(logListParamsSchema.parse({})).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
      action: undefined,
      dateRange: 'all',
      startDate: undefined,
      endDate: undefined,
    });
  });

  it('coerces string numbers and trims q/action', () => {
    expect(
      logListParamsSchema.parse({
        page: '3',
        pageSize: '50',
        q: '  alice  ',
        action: '  login  ',
        dateRange: 'custom',
        startDate: '2026-12-01',
        endDate: '2026-12-07',
      })
    ).toEqual({
      page: 3,
      pageSize: 50,
      q: 'alice',
      action: 'login',
      dateRange: 'custom',
      startDate: '2026-12-01',
      endDate: '2026-12-07',
    });
  });

  it('falls back invalid values to defaults', () => {
    expect(
      logListParamsSchema.parse({
        page: 'abc',
        pageSize: '7',
        q: 'a'.repeat(65),
        action: 'x'.repeat(101),
        dateRange: 'xxx',
        startDate: '2026-13-40',
        endDate: 'not-a-date',
      })
    ).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
      action: undefined,
      dateRange: 'all',
      startDate: undefined,
      endDate: undefined,
    });
  });

  it('treats blank q and action as undefined', () => {
    const parsed = logListParamsSchema.parse({ q: '   ', action: '   ' });
    expect(parsed.q).toBeUndefined();
    expect(parsed.action).toBeUndefined();
  });

  it('preserves valid preset values', () => {
    for (const preset of ['all', 'today', 'yesterday', 'week', 'month', 'custom'] as const) {
      expect(logListParamsSchema.parse({ dateRange: preset }).dateRange).toBe(preset);
    }
  });
});
