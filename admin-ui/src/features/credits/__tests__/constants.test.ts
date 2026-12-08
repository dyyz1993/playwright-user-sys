import { describe, expect, it } from 'vitest';
import { creditTypeView } from '@/lib/status-labels';
import { CREDIT_ACTION_OPTIONS, CREDIT_ACTION_SIGN, CREDIT_DATE_RANGE_OPTIONS } from '../constants';
import { creditListParamsSchema } from '../schemas';

describe('credits constants', () => {
  it('CREDIT_ACTION_SIGN 的键与 CREDIT_ACTION_OPTIONS 中的非空取值一致', () => {
    const signKeys = Object.keys(CREDIT_ACTION_SIGN).sort();
    const optionValues = CREDIT_ACTION_OPTIONS.map((item) => item.value)
      .filter((value): value is NonNullable<typeof value> => value !== undefined)
      .sort();
    expect(optionValues).toEqual(signKeys);
  });

  it('CREDIT_ACTION_OPTIONS 的全部项与三个类型文字和 creditTypeView 逐字一致', () => {
    expect(CREDIT_ACTION_OPTIONS[0]).toEqual({ value: undefined, label: '全部类型' });

    const typedOptions = CREDIT_ACTION_OPTIONS.filter(
      (item): item is { value: 'recharge' | 'use' | 'refund'; label: string } => item.value !== undefined
    );
    expect(typedOptions).toHaveLength(3);
    for (const option of typedOptions) {
      expect(option.label).toBe(creditTypeView(option.value).label);
    }
  });

  it('CREDIT_DATE_RANGE_OPTIONS 的取值与 schema 的 dateRange 枚举一致', () => {
    const expectedValues = ['all', 'today', 'yesterday', 'week', 'month', 'custom'];
    expect(CREDIT_DATE_RANGE_OPTIONS.map((item) => item.value)).toEqual(expectedValues);
    expect(CREDIT_DATE_RANGE_OPTIONS.map((item) => item.label)).toEqual([
      '全部时间',
      '今天',
      '昨天',
      '本周',
      '本月',
      '自定义',
    ]);
    for (const option of CREDIT_DATE_RANGE_OPTIONS) {
      expect(creditListParamsSchema.parse({ dateRange: option.value }).dateRange).toBe(option.value);
    }
  });
});
