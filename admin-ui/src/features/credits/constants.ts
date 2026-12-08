import type { DateRangePreset } from '@/components/shared/FilterBar';
import { creditTypeView } from '@/lib/status-labels';
import type { CreditListParams } from './schemas';

/** 正负号由 action 决定（amount 在后端恒为正数） */
export const CREDIT_ACTION_SIGN = {
  recharge: 1,
  use: -1,
  refund: 1,
} as const;

export const CREDIT_ACTION_OPTIONS: { value: CreditListParams['action']; label: string }[] = [
  { value: undefined, label: '全部类型' },
  { value: 'recharge', label: creditTypeView('recharge').label },
  { value: 'use', label: creditTypeView('use').label },
  { value: 'refund', label: creditTypeView('refund').label },
];

export const CREDIT_DATE_RANGE_OPTIONS: { value: DateRangePreset; label: string }[] = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: 'yesterday', label: '昨天' },
  { value: 'week', label: '本周' },
  { value: 'month', label: '本月' },
  { value: 'custom', label: '自定义' },
];
