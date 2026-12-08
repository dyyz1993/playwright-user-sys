import { describe, expect, it } from 'vitest';
import {
  ACTIVE_SESSION_STATUSES,
  AUTO_REFRESH_STORAGE_KEY,
  IDLE_POLL_INTERVAL_MS,
  POLL_INTERVAL_MS,
  RELEASABLE_SESSION_STATUSES,
  SESSION_DATE_RANGE_OPTIONS,
  SESSION_PAGE_SIZE_OPTIONS,
  SESSION_STATUS_OPTIONS,
} from '../constants';
import { sessionListParamsSchema } from '../schemas';

describe('sessions constants', () => {
  it('defines ACTIVE_SESSION_STATUSES and RELEASABLE_SESSION_STATUSES accurately', () => {
    expect(ACTIVE_SESSION_STATUSES).toEqual(['created', 'connected']);
    expect(RELEASABLE_SESSION_STATUSES).toEqual(['created', 'connected', 'disconnected', 'error']);
  });

  it('aligns SESSION_STATUS_OPTIONS with schema enum and labels', () => {
    expect(SESSION_STATUS_OPTIONS).toEqual([
      { value: undefined, label: '全部状态' },
      { value: 'active', label: '进行中' },
      { value: 'ended', label: '已结束' },
      { value: 'error', label: '异常' },
    ]);
    for (const opt of SESSION_STATUS_OPTIONS) {
      if (opt.value !== undefined) {
        expect(sessionListParamsSchema.parse({ status: opt.value }).status).toBe(opt.value);
      }
    }
  });

  it('aligns SESSION_DATE_RANGE_OPTIONS with schema enum and labels', () => {
    const presetValues = SESSION_DATE_RANGE_OPTIONS.map((o) => o.value);
    expect(presetValues).toEqual(['all', 'today', 'yesterday', 'week', 'month', 'custom']);
    expect(SESSION_DATE_RANGE_OPTIONS.map((o) => o.label)).toEqual(['全部', '今天', '昨天', '本周', '本月', '自定义']);
    for (const value of presetValues) {
      expect(sessionListParamsSchema.parse({ dateRange: value }).dateRange).toBe(value);
    }
  });

  it('defines pagination, polling intervals, and storage key', () => {
    expect(SESSION_PAGE_SIZE_OPTIONS).toEqual([20, 50, 100]);
    expect(POLL_INTERVAL_MS).toBe(15_000);
    expect(IDLE_POLL_INTERVAL_MS).toBe(60_000);
    expect(AUTO_REFRESH_STORAGE_KEY).toBe('sessions.autoRefresh');
  });
});
