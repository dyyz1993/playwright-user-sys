import { endOfDay, parse, startOfDay } from 'date-fns';
import { describe, expect, it } from 'vitest';
import { logListParamsSchema } from '../schemas';
import {
  buildLogActionOptions,
  formatLogDetails,
  getDefaultCustomDateRange,
  isCustomDateRangeInvalid,
  toLogListQuery,
  toLogStatsQuery,
} from '../utils';

describe('logs utils', () => {
  describe('toLogListQuery', () => {
    it('maps preset date ranges directly without startDate/endDate', () => {
      for (const preset of ['all', 'today', 'yesterday', 'week', 'month'] as const) {
        const params = logListParamsSchema.parse({ dateRange: preset });
        expect(toLogListQuery(params)).toEqual({
          page: 1,
          limit: 20,
          dateRange: preset,
        });
      }
    });

    it('maps custom dateRange to local startOfDay and endOfDay ISO timestamps', () => {
      const params = logListParamsSchema.parse({
        page: 2,
        pageSize: 50,
        action: 'login',
        q: 'alice',
        dateRange: 'custom',
        startDate: '2026-12-01',
        endDate: '2026-12-07',
      });
      const expectedStart = startOfDay(parse('2026-12-01', 'yyyy-MM-dd', new Date())).toISOString();
      const expectedEnd = endOfDay(parse('2026-12-07', 'yyyy-MM-dd', new Date())).toISOString();

      expect(toLogListQuery(params)).toEqual({
        page: 2,
        limit: 50,
        action: 'login',
        search: 'alice',
        startDate: expectedStart,
        endDate: expectedEnd,
      });
    });

    it('omits action and search when empty', () => {
      const params = logListParamsSchema.parse({ action: '', q: '' });
      const query = toLogListQuery(params);
      expect(query).not.toHaveProperty('action');
      expect(query).not.toHaveProperty('search');
    });
  });

  describe('toLogStatsQuery', () => {
    it('maps yesterday and custom to all, and keeps others unchanged', () => {
      expect(toLogStatsQuery(logListParamsSchema.parse({ dateRange: 'all' }))).toEqual({ dateRange: 'all' });
      expect(toLogStatsQuery(logListParamsSchema.parse({ dateRange: 'today' }))).toEqual({ dateRange: 'today' });
      expect(toLogStatsQuery(logListParamsSchema.parse({ dateRange: 'week' }))).toEqual({ dateRange: 'week' });
      expect(toLogStatsQuery(logListParamsSchema.parse({ dateRange: 'month' }))).toEqual({ dateRange: 'month' });
      expect(toLogStatsQuery(logListParamsSchema.parse({ dateRange: 'yesterday' }))).toEqual({ dateRange: 'all' });
      expect(
        toLogStatsQuery(
          logListParamsSchema.parse({
            dateRange: 'custom',
            startDate: '2026-12-01',
            endDate: '2026-12-07',
          })
        )
      ).toEqual({ dateRange: 'all' });
    });
  });

  describe('buildLogActionOptions', () => {
    it('sorts by count descending, then name with zh-CN localeCompare', () => {
      const options = buildLogActionOptions({ login: 4, 创建用户: 5, 登录: 27, 登出: 5 }, { showCount: true });
      expect(options).toEqual([
        { value: undefined, label: '全部操作类型' },
        { value: '登录', label: '登录（27）' },
        { value: '创建用户', label: '创建用户（5）' },
        { value: '登出', label: '登出（5）' },
        { value: 'login', label: 'login（4）' },
      ]);
    });

    it('omits counts when showCount is false', () => {
      const options = buildLogActionOptions({ 登录: 27, login: 4 }, { showCount: false });
      expect(options).toEqual([
        { value: undefined, label: '全部操作类型' },
        { value: '登录', label: '登录' },
        { value: 'login', label: 'login' },
      ]);
    });

    it('appends unknown currentAction without count and avoids duplicates', () => {
      const withUnknown = buildLogActionOptions({ 登录: 27 }, { showCount: true, currentAction: 'user.delete' });
      expect(withUnknown).toEqual([
        { value: undefined, label: '全部操作类型' },
        { value: '登录', label: '登录（27）' },
        { value: 'user.delete', label: 'user.delete' },
      ]);

      const withExisting = buildLogActionOptions({ 登录: 27 }, { showCount: true, currentAction: '登录' });
      expect(withExisting).toHaveLength(2);
    });
  });

  describe('formatLogDetails', () => {
    it('formats object with 2-space indentation, preserves key order and keeps HTML as plain text', () => {
      const text = formatLogDetails({
        z: 1,
        a: '<script>alert(1)</script>',
        nested: { ok: true },
      });
      expect(text).toBe(JSON.stringify({ z: 1, a: '<script>alert(1)</script>', nested: { ok: true } }, null, 2));
      expect(text.indexOf('"z"')).toBeLessThan(text.indexOf('"a"'));
      expect(text).toContain('<script>alert(1)</script>');
    });

    it('returns empty string for null or undefined', () => {
      expect(formatLogDetails(null)).toBe('');
      expect(formatLogDetails(undefined)).toBe('');
    });
  });

  describe('custom date range helpers', () => {
    it('detects invalid custom range when startDate > endDate', () => {
      expect(isCustomDateRangeInvalid('2026-12-08', '2026-12-07')).toBe(true);
      expect(isCustomDateRangeInvalid('2026-12-07', '2026-12-07')).toBe(false);
      expect(isCustomDateRangeInvalid('2026-12-01', '2026-12-07')).toBe(false);
    });

    it('builds default 7-day custom range ending on reference date', () => {
      expect(getDefaultCustomDateRange(new Date(2026, 11, 7))).toEqual({
        startDate: '2026-12-01',
        endDate: '2026-12-07',
      });
    });
  });
});
