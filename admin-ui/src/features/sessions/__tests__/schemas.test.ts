import { describe, expect, it } from 'vitest';
import { sessionListParamsSchema } from '../schemas';

describe('sessionListParamsSchema (AC-sessions-48)', () => {
  it('applies default values when input is empty', () => {
    const parsed = sessionListParamsSchema.parse({});
    expect(parsed).toEqual({
      page: 1,
      pageSize: 20,
      userId: undefined,
      status: undefined,
      q: undefined,
      machine: undefined,
      dateRange: 'all',
      startDate: undefined,
      endDate: undefined,
      sort: 'created_at',
      order: 'desc',
    });
  });

  it('preserves all valid values and strips unknown keys like session', () => {
    const parsed = sessionListParamsSchema.parse({
      page: '3',
      pageSize: '50',
      userId: '42',
      status: 'active',
      q: '  a1b2c3  ',
      machine: '  machine-01  ',
      dateRange: 'custom',
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      sort: 'updated_at',
      order: 'asc',
      session: '550e8400-e29b-41d4-a716-446655440000',
    });

    expect(parsed).toEqual({
      page: 3,
      pageSize: 50,
      userId: '42',
      status: 'active',
      q: 'a1b2c3',
      machine: 'machine-01',
      dateRange: 'custom',
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      sort: 'updated_at',
      order: 'asc',
    });
    expect('session' in parsed).toBe(false);
  });

  it('falls back invalid values to defaults without throwing', () => {
    expect(sessionListParamsSchema.parse({ page: '0' }).page).toBe(1);
    expect(sessionListParamsSchema.parse({ page: 'abc' }).page).toBe(1);
    expect(sessionListParamsSchema.parse({ pageSize: '30' }).pageSize).toBe(20);
    expect(sessionListParamsSchema.parse({ status: 'foo' }).status).toBeUndefined();
    expect(sessionListParamsSchema.parse({ dateRange: 'last7d' }).dateRange).toBe('all');
    expect(sessionListParamsSchema.parse({ dateRange: 'week' }).dateRange).toBe('week');
    expect(sessionListParamsSchema.parse({ startDate: '2026-13-01' }).startDate).toBeUndefined();
    expect(sessionListParamsSchema.parse({ endDate: '2026-02-30' }).endDate).toBeUndefined();
    expect(sessionListParamsSchema.parse({ sort: 'username' }).sort).toBe('created_at');
    expect(sessionListParamsSchema.parse({ order: 'up' }).order).toBe('desc');
    expect(sessionListParamsSchema.parse({ userId: 'abc' }).userId).toBeUndefined();
    expect(sessionListParamsSchema.parse({ userId: '' }).userId).toBeUndefined();
  });

  it('enforces max length on q and machine and treats empty strings as undefined', () => {
    expect(sessionListParamsSchema.parse({ q: 'a'.repeat(64) }).q).toBe('a'.repeat(64));
    expect(sessionListParamsSchema.parse({ q: 'a'.repeat(65) }).q).toBeUndefined();
    expect(sessionListParamsSchema.parse({ q: '   ' }).q).toBeUndefined();

    expect(sessionListParamsSchema.parse({ machine: 'm'.repeat(128) }).machine).toBe('m'.repeat(128));
    expect(sessionListParamsSchema.parse({ machine: 'm'.repeat(129) }).machine).toBeUndefined();
    expect(sessionListParamsSchema.parse({ machine: '   ' }).machine).toBeUndefined();
  });

  it('accepts all valid sort and pageSize options', () => {
    for (const sort of ['created_at', 'duration', 'credits_used', 'updated_at'] as const) {
      expect(sessionListParamsSchema.parse({ sort }).sort).toBe(sort);
    }
    for (const pageSize of [20, 50, 100] as const) {
      expect(sessionListParamsSchema.parse({ pageSize: String(pageSize) }).pageSize).toBe(pageSize);
    }
  });
});
