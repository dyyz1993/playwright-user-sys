import { describe, expect, it } from 'vitest';
import { cloudPageParamsSchema, customRangeSchema, pricingFormSchema, reconciliationFormSchema } from '../schemas';

describe('cloudPageParamsSchema', () => {
  it('合法参数原样解析', () => {
    const parsed = cloudPageParamsSchema.parse({
      range: 'custom',
      from: '2026-12-01',
      to: '2026-12-10',
      userId: '7',
      placement: 'auto',
      endReason: 'idle_timeout',
      page: '3',
      pageSize: '50',
      usage: '42',
    });
    expect(parsed).toMatchObject({
      range: 'custom',
      from: '2026-12-01',
      to: '2026-12-10',
      userId: 7,
      placement: 'auto',
      endReason: 'idle_timeout',
      page: 3,
      pageSize: 50,
      usage: '42',
    });
  });

  it('空参数回落默认值（近 7 天 / 第 1 页 / 每页 20）', () => {
    const parsed = cloudPageParamsSchema.parse({});
    expect(parsed.range).toBe('7d');
    expect(parsed.from).toBeUndefined();
    expect(parsed.to).toBeUndefined();
    expect(parsed.page).toBe(1);
    expect(parsed.pageSize).toBe(20);
  });

  it('非法值回落而不是报错（未知预设、负页码、每页条数不在选项里、坏日期）', () => {
    const parsed = cloudPageParamsSchema.parse({
      range: 'forever',
      page: '-2',
      pageSize: '33',
      from: '2026-02-30',
      userId: '0',
      placement: 'sometimes',
      endReason: 'not_a_reason',
      usage: 'x'.repeat(80),
    });
    expect(parsed.range).toBe('7d');
    expect(parsed.page).toBe(1);
    expect(parsed.pageSize).toBe(20);
    expect(parsed.from).toBeUndefined();
    expect(parsed.userId).toBeUndefined();
    expect(parsed.placement).toBeUndefined();
    expect(parsed.endReason).toBeUndefined();
    expect(parsed.usage).toBeUndefined();
  });
});

describe('customRangeSchema', () => {
  it('from 晚于 to 不通过', () => {
    expect(customRangeSchema.safeParse({ from: '2026-12-10', to: '2026-12-01' }).success).toBe(false);
    expect(customRangeSchema.safeParse({ from: '2026-12-01', to: '2026-12-10' }).success).toBe(true);
    expect(customRangeSchema.safeParse({ from: '2026-02-30', to: '2026-03-01' }).success).toBe(false);
  });
});

describe('pricingFormSchema', () => {
  const base = {
    displayName: 'Cloudflare Browser Run',
    currency: 'USD',
    pricePerHour: '0.09',
    billingIncrementSeconds: '1',
    freeDailySeconds: '600',
    freeMonthlySeconds: '',
    quotaResetHourUtc: '0',
    dailyBudgetSeconds: '',
    sourceUrl: '',
    notes: '',
  };

  it('合法输入通过；留空的额度 / 预算也通过（含义是提交 null）', () => {
    expect(pricingFormSchema.safeParse(base).success).toBe(true);
  });

  it('校验错误文案', () => {
    const parsed = pricingFormSchema.safeParse({
      ...base,
      displayName: '  ',
      currency: 'US$',
      pricePerHour: '-1',
      billingIncrementSeconds: '0',
      quotaResetHourUtc: '24',
      sourceUrl: 'ftp://x',
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const messages = parsed.error.issues.map((issue) => issue.message);
    expect(messages).toContain('显示名不能为空');
    expect(messages).toContain('币种用 ISO 代码（如 USD）');
    expect(messages).toContain('单价 / 小时不能是负数');
    expect(messages).toContain('计费粒度必须是不小于 1 的整数秒');
    expect(messages).toContain('重置时刻是 UTC 小时，取值 0–23');
    expect(messages).toContain('出处链接要是 http(s) 地址，留空表示没有');
  });

  it('每日免费额度必须是非负整数', () => {
    const parsed = pricingFormSchema.safeParse({ ...base, freeDailySeconds: '1.5' });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues.map((issue) => issue.message)).toContain('每日免费额度必须是非负整数，留空表示没有');
  });
});

describe('reconciliationFormSchema', () => {
  const base = {
    period: '2026-12',
    providerKind: 'cloudflare',
    reportedSeconds: '3600',
    reportedCost: '0.42',
    note: '',
  };

  it('合法输入通过（日粒度对账期也行）', () => {
    expect(reconciliationFormSchema.safeParse({ ...base, period: '2026-12-31' }).success).toBe(true);
  });

  it('校验错误文案：坏格式、不存在的日期、负数、非整数秒数、空厂商', () => {
    const parsed = reconciliationFormSchema.safeParse({
      ...base,
      period: '2026-13',
      reportedSeconds: '1.5',
      providerKind: '',
      reportedCost: '-0.1',
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const messages = parsed.error.issues.map((issue) => issue.message);
    // 2026-13 形状合法但月份不存在，报的是「不存在」
    expect(messages).toContain('对账期的月份 / 日期不存在');
    expect(reconciliationFormSchema.safeParse({ ...base, period: '2026-1' }).success).toBe(false);
    expect(messages).toContain('厂商秒数必须是整数');
    expect(messages).toContain('厂商费用不能是负数');
    expect(messages).toContain('请选择厂商');
  });

  it('留空的厂商数字通过（= 没有抄到）', () => {
    expect(reconciliationFormSchema.safeParse({ ...base, reportedSeconds: '', reportedCost: '' }).success).toBe(true);
  });
});
