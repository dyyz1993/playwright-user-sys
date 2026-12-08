import { endOfDay, format, parse, startOfDay, subDays } from 'date-fns';
import { formatJson } from '@/lib/format';
import { LOG_STATS_RANGE } from './constants';
import type { LogListParams } from './schemas';
import type { LogActionOption, LogListQuery, LogStatsQuery } from './types';

export function getDefaultCustomDateRange(now: Date = new Date()): { startDate: string; endDate: string } {
  return {
    startDate: format(subDays(now, 6), 'yyyy-MM-dd'),
    endDate: format(now, 'yyyy-MM-dd'),
  };
}

export function isCustomDateRangeInvalid(startDate?: string, endDate?: string): boolean {
  if (!startDate || !endDate) return false;
  return startDate > endDate;
}

export function toLogListQuery(params: LogListParams): LogListQuery {
  const base: LogListQuery = {
    page: params.page,
    limit: params.pageSize,
  };
  if (params.action) base.action = params.action;
  if (params.q) base.search = params.q;

  if (params.dateRange !== 'custom') {
    return { ...base, dateRange: params.dateRange };
  }

  if (params.startDate && params.endDate) {
    const from = parse(params.startDate, 'yyyy-MM-dd', new Date());
    const to = parse(params.endDate, 'yyyy-MM-dd', new Date());
    return {
      ...base,
      startDate: startOfDay(from).toISOString(),
      endDate: endOfDay(to).toISOString(),
    };
  }

  return base;
}

export function toLogStatsQuery(params: LogListParams): LogStatsQuery {
  return { dateRange: LOG_STATS_RANGE[params.dateRange].statsRange };
}

export function buildLogActionOptions(
  byAction: Record<string, number> | undefined,
  options: { showCount: boolean; currentAction?: string }
): LogActionOption[] {
  const entries = Object.entries(byAction ?? {}).sort(([nameA, countA], [nameB, countB]) => {
    if (countB !== countA) return countB - countA;
    return nameA.localeCompare(nameB, 'zh-CN');
  });

  const result: LogActionOption[] = [
    { value: undefined, label: '全部操作类型' },
    ...entries.map(([name, count]) => ({
      value: name,
      label: options.showCount ? `${name}（${count}）` : name,
    })),
  ];

  if (options.currentAction && !entries.some(([name]) => name === options.currentAction)) {
    result.push({ value: options.currentAction, label: options.currentAction });
  }

  return result;
}

export function formatLogDetails(details: Record<string, unknown> | null | undefined): string {
  if (details === null || details === undefined) return '';
  return formatJson(details);
}
