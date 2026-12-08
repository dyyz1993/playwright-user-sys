import { endOfDay, parse, startOfDay } from 'date-fns';
import { describe, expect, it } from 'vitest';
import type { CreditListParams } from '../schemas';
import {
  formatCreditChange,
  getCreditActionSign,
  getDefaultCustomDateRange,
  isCustomDateRangeInvalid,
  isValidDateString,
  toCreditHistoryQuery,
} from '../utils';

function makeParams(overrides: Partial<CreditListParams> = {}): CreditListParams {
  return {
    page: 1,
    pageSize: 20,
    userId: undefined,
    action: undefined,
    dateRange: 'all',
    startDate: undefined,
    endDate: undefined,
    sort: 'created_at',
    order: 'desc',
    ...overrides,
  };
}

describe('credits utils', () => {
  describe('getCreditActionSign', () => {
    it('充值和退还返回 1，消耗返回 -1，未知类型返回 0', () => {
      expect(getCreditActionSign('recharge')).toBe(1);
      expect(getCreditActionSign('refund')).toBe(1);
      expect(getCreditActionSign('use')).toBe(-1);
      expect(getCreditActionSign('adjust')).toBe(0);
      expect(getCreditActionSign('')).toBe(0);
    });
  });

  describe('formatCreditChange', () => {
    it('按符号拼接正负号并做千分位格式化，未知类型不带符号', () => {
      expect(formatCreditChange(1, 100)).toBe('+100');
      expect(formatCreditChange(1, 10000)).toBe('+10,000');
      expect(formatCreditChange(-1, 5)).toBe('-5');
      expect(formatCreditChange(-1, 12345)).toBe('-12,345');
      expect(formatCreditChange(0, 3)).toBe('3');
      expect(formatCreditChange(0, 1200)).toBe('1,200');
    });
  });

  describe('isValidDateString', () => {
    it('校验真实存在的 YYYY-MM-DD 日期', () => {
      expect(isValidDateString('2026-12-07')).toBe(true);
      expect(isValidDateString('2024-02-29')).toBe(true);
      expect(isValidDateString('2026-13-40')).toBe(false);
      expect(isValidDateString('2026-02-30')).toBe(false);
      expect(isValidDateString('2026/12/01')).toBe(false);
      expect(isValidDateString(undefined)).toBe(false);
    });
  });

  describe('getDefaultCustomDateRange', () => {
    it('返回包含今天在内的最近 7 天（往前 6 天至今天）', () => {
      const ref = new Date(2026, 11, 7, 15, 30, 0);
      expect(getDefaultCustomDateRange(ref)).toEqual({
        startDate: '2026-12-01',
        endDate: '2026-12-07',
      });
    });
  });

  describe('isCustomDateRangeInvalid', () => {
    it('仅当 custom 且开始日期晚于结束日期时返回 true', () => {
      expect(
        isCustomDateRangeInvalid({
          dateRange: 'custom',
          startDate: '2026-12-08',
          endDate: '2026-12-07',
        })
      ).toBe(true);
      expect(
        isCustomDateRangeInvalid({
          dateRange: 'custom',
          startDate: '2026-12-07',
          endDate: '2026-12-07',
        })
      ).toBe(false);
      expect(
        isCustomDateRangeInvalid({
          dateRange: 'week',
          startDate: '2026-12-08',
          endDate: '2026-12-07',
        })
      ).toBe(false);
    });
  });

  describe('toCreditHistoryQuery', () => {
    it('undefined 的 userId 和 action 不带进请求参数', () => {
      const query = toCreditHistoryQuery(makeParams());
      expect(query).toEqual({
        page: 1,
        limit: 20,
        dateRange: 'all',
        sort: 'created_at',
        order: 'desc',
      });
      expect('userId' in query).toBe(false);
      expect('action' in query).toBe(false);
      expect('startDate' in query).toBe(false);
      expect('endDate' in query).toBe(false);
    });

    it('5 个预设映射到同名 dateRange，且不带起止日期', () => {
      for (const preset of ['all', 'today', 'yesterday', 'week', 'month'] as const) {
        const query = toCreditHistoryQuery(
          makeParams({
            dateRange: preset,
            startDate: '2026-12-01',
            endDate: '2026-12-07',
            userId: 42,
            action: 'use',
            order: 'asc',
            page: 2,
            pageSize: 50,
          })
        );
        expect(query).toEqual({
          page: 2,
          limit: 50,
          userId: 42,
          action: 'use',
          dateRange: preset,
          sort: 'created_at',
          order: 'asc',
        });
        expect('startDate' in query).toBe(false);
        expect('endDate' in query).toBe(false);
      }
    });

    it('custom 时不带 dateRange，把起止日期转换为本地零点与 23:59:59.999 的 ISO 时间', () => {
      const query = toCreditHistoryQuery(
        makeParams({
          dateRange: 'custom',
          startDate: '2026-12-01',
          endDate: '2026-12-07',
          order: 'asc',
        })
      );

      const expectedStart = startOfDay(parse('2026-12-01', 'yyyy-MM-dd', new Date())).toISOString();
      const expectedEnd = endOfDay(parse('2026-12-07', 'yyyy-MM-dd', new Date())).toISOString();

      expect(query).toEqual({
        page: 1,
        limit: 20,
        startDate: expectedStart,
        endDate: expectedEnd,
        sort: 'created_at',
        order: 'asc',
      });
      expect('dateRange' in query).toBe(false);
    });
  });
});
