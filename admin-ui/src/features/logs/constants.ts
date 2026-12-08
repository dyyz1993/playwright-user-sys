import type { LogDateRange } from './schemas';

export const LOG_DEFAULT_PAGE_SIZE = 20 as const;

export const LOG_DATE_RANGE_OPTIONS: { value: LogDateRange; label: string }[] = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: 'yesterday', label: '昨天' },
  { value: 'week', label: '本周' },
  { value: 'month', label: '本月' },
  { value: 'custom', label: '自定义' },
];

/**
 * 列表 dateRange → stats 接口的 dateRange 映射与是否展示数量。
 * yesterday 与 custom 在 stats 端回退为 all 且不展示数量，避免数字与当前筛选口径不一致。
 */
export const LOG_STATS_RANGE: Record<
  LogDateRange,
  { statsRange: 'all' | 'today' | 'week' | 'month'; showCount: boolean }
> = {
  all: { statsRange: 'all', showCount: true },
  today: { statsRange: 'today', showCount: true },
  yesterday: { statsRange: 'all', showCount: false },
  week: { statsRange: 'week', showCount: true },
  month: { statsRange: 'month', showCount: true },
  custom: { statsRange: 'all', showCount: false },
};
