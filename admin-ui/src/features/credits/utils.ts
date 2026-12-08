import { endOfDay, format, parse, startOfDay, subDays } from 'date-fns';
import { formatNumber } from '@/lib/format';
import { CREDIT_ACTION_SIGN } from './constants';
import { isValidDateString, type CreditListParams } from './schemas';
import type { CreditHistoryQuery } from './types';

export { isValidDateString };

/** 自定义日期范围的默认值：包含今天在内的最近 7 天（今天往前 6 天至今天） */
export function getDefaultCustomDateRange(now: Date = new Date()): { startDate: string; endDate: string } {
  return {
    startDate: format(subDays(now, 6), 'yyyy-MM-dd'),
    endDate: format(now, 'yyyy-MM-dd'),
  };
}

/** 仅当 dateRange 为 custom 且起止日期合法但开始晚于结束时判定为非法 */
export function isCustomDateRangeInvalid(
  params: Pick<CreditListParams, 'dateRange' | 'startDate' | 'endDate'>
): boolean {
  if (params.dateRange !== 'custom') return false;
  if (!isValidDateString(params.startDate) || !isValidDateString(params.endDate)) return false;
  return params.startDate > params.endDate;
}

/** URL 参数映射为 GET /api/admin/credits/history 查询参数 */
export function toCreditHistoryQuery(p: CreditListParams): CreditHistoryQuery {
  const base: CreditHistoryQuery = {
    page: p.page,
    limit: p.pageSize,
    sort: p.sort,
    order: p.order,
  };
  if (p.userId !== undefined) base.userId = p.userId;
  if (p.action !== undefined) base.action = p.action;
  if (p.dateRange !== 'custom') {
    return { ...base, dateRange: p.dateRange };
  }
  const fallback = getDefaultCustomDateRange();
  const startText = isValidDateString(p.startDate) ? p.startDate : fallback.startDate;
  const endText = isValidDateString(p.endDate) ? p.endDate : fallback.endDate;
  const from = parse(startText, 'yyyy-MM-dd', new Date());
  const to = parse(endText, 'yyyy-MM-dd', new Date());
  return {
    ...base,
    startDate: startOfDay(from).toISOString(),
    endDate: endOfDay(to).toISOString(),
  };
}

/** 已知操作类型返回 1 / -1，未知类型返回 0 */
export function getCreditActionSign(action: string): 1 | -1 | 0 {
  if (Object.hasOwn(CREDIT_ACTION_SIGN, action)) {
    return CREDIT_ACTION_SIGN[action as keyof typeof CREDIT_ACTION_SIGN];
  }
  return 0;
}

/** 按符号格式化积分变动金额（正数带 +，负数带 -，未知类型不带符号） */
export function formatCreditChange(sign: 1 | -1 | 0, amount: number): string {
  const formatted = formatNumber(amount);
  if (sign > 0) return `+${formatted}`;
  if (sign < 0) return `-${formatted}`;
  return formatted;
}
