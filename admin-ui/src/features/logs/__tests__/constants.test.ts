import { describe, expect, it } from 'vitest';
import { LOG_DATE_RANGE_OPTIONS, LOG_DEFAULT_PAGE_SIZE, LOG_STATS_RANGE } from '../constants';
import { logListParamsSchema } from '../schemas';

describe('logs constants', () => {
  it('covers all 6 dateRange presets in LOG_STATS_RANGE', () => {
    const presets = logListParamsSchema.shape.dateRange.removeCatch().options;
    expect(Object.keys(LOG_STATS_RANGE).sort()).toEqual([...presets].sort());
  });

  it('matches LOG_DATE_RANGE_OPTIONS values with schema dateRange enum', () => {
    const presets = logListParamsSchema.shape.dateRange.removeCatch().options;
    expect(LOG_DATE_RANGE_OPTIONS.map((item) => item.value)).toEqual(presets);
  });

  it('uses 20 as default page size', () => {
    expect(LOG_DEFAULT_PAGE_SIZE).toBe(20);
  });
});
