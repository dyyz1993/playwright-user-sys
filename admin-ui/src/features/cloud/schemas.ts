import { z } from 'zod';
import { CLOUD_END_REASON_VALUES, CLOUD_PLACEMENT_VALUES, CLOUD_RANGE_VALUES } from './constants';

/** 接口口径的日期串：YYYY-MM-DD（后端按 UTC 日边界解释） */
const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .refine((value) => {
    // 日历上真实存在的日期（2026-02-30 不会报错只会顺延，所以要回比对）
    const time = Date.parse(`${value}T00:00:00.000Z`);
    return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
  }, '日期不存在');

/** 整页 URL 参数：时间范围 + 流水筛选 + 分页 + 打开的流水抽屉（usage=<流水 id>） */
export const cloudPageParamsSchema = z.object({
  range: z.enum(CLOUD_RANGE_VALUES).catch('7d'),
  from: dateString.optional().catch(undefined),
  to: dateString.optional().catch(undefined),
  userId: z.coerce.number().int().positive().optional().catch(undefined),
  placement: z.enum(CLOUD_PLACEMENT_VALUES).optional().catch(undefined),
  endReason: z.enum(CLOUD_END_REASON_VALUES).optional().catch(undefined),
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .pipe(z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100)]))
    .catch(20),
  usage: z.string().max(64).optional().catch(undefined),
});

export type CloudPageParams = z.infer<typeof cloudPageParamsSchema>;

/** 自定义范围的两个日期：from ≤ to 才算合法 */
export const customRangeSchema = z
  .object({ from: dateString, to: dateString })
  .refine((value) => value.from <= value.to, '开始日期不能晚于结束日期');

// ---------- 价目表单 ----------
// 约定：schema 只负责校验（字段保持输入的字符串形状），数字换算和「留空 = null」由
// utils.buildPricingPatch 在提交时统一做——zod transform 和 shadcn FormField 的类型
// 约束不兼容（ControllerProps 的第三泛型固定回退到输入形状），机器页的表单也是这个模式。

const optionalSecondsField = (label: string) =>
  z.union([z.string(), z.number()]).superRefine((value, ctx) => {
    const text = typeof value === 'number' ? `${value}` : value.trim();
    if (text === '') return;
    const num = Number(text);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label}必须是非负整数，留空表示没有` });
    }
  });

const pricingNumberField = (label: string) =>
  z.union([z.string(), z.number()]).superRefine((value, ctx) => {
    const text = typeof value === 'number' ? `${value}` : value.trim();
    if (text === '') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label}不能为空` });
      return;
    }
    const num = Number(text);
    if (!Number.isFinite(num) || num < 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label}不能是负数` });
    }
  });

const HOUR_MESSAGE = '重置时刻是 UTC 小时，取值 0–23';

/** 价目编辑表单：免费额度 / 预算留空 = 没有 / 不限（提交为 null）；计费粒度是秒 */
export const pricingFormSchema = z.object({
  displayName: z.string().trim().min(1, '显示名不能为空').max(128, '显示名不能超过 128 个字符'),
  currency: z
    .string()
    .trim()
    .min(1, '币种不能为空')
    .max(8, '币种不能超过 8 个字符')
    .regex(/^[A-Za-z]{3,8}$/, '币种用 ISO 代码（如 USD）'),
  pricePerHour: pricingNumberField('单价 / 小时'),
  billingIncrementSeconds: z.union([z.string(), z.number()]).superRefine((value, ctx) => {
    const text = typeof value === 'number' ? `${value}` : value.trim();
    if (text === '') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '计费粒度不能为空' });
      return;
    }
    const num = Number(text);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '计费粒度必须是不小于 1 的整数秒' });
      return;
    }
    if (num > 86400) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '计费粒度不能超过 86400 秒（1 天）' });
    }
  }),
  freeDailySeconds: optionalSecondsField('每日免费额度'),
  freeMonthlySeconds: optionalSecondsField('每月免费额度'),
  quotaResetHourUtc: z.union([z.string(), z.number()]).superRefine((value, ctx) => {
    const text = typeof value === 'number' ? `${value}` : value.trim();
    const num = Number(text);
    if (text === '' || !Number.isInteger(num) || num < 0 || num > 23) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: HOUR_MESSAGE });
    }
  }),
  dailyBudgetSeconds: optionalSecondsField('每日预算'),
  sourceUrl: z
    .string()
    .refine(
      (value) => value.trim() === '' || /^https?:\/\/\S+$/.test(value.trim()),
      '出处链接要是 http(s) 地址，留空表示没有'
    ),
  notes: z.string().refine((value) => value.trim().length <= 1024, '备注不能超过 1024 个字符'),
});

export type PricingFormInput = z.input<typeof pricingFormSchema>;

// ---------- 对账表单 ----------

/** 对账期：YYYY-MM 或 YYYY-MM-DD，月 / 日必须真实存在 */
export const reconciliationPeriodField = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}(-\d{2})?$/, '对账期格式应为 YYYY-MM 或 YYYY-MM-DD')
  .refine((value) => {
    const time = Date.parse(`${value.slice(0, 10)}T00:00:00.000Z`);
    if (Number.isNaN(time)) return false;
    return new Date(time).toISOString().startsWith(value.slice(0, 10));
  }, '对账期的月份 / 日期不存在');

const reconciliationNumberField = (label: string, { integer = false }: { integer?: boolean } = {}) =>
  z.union([z.string(), z.number()]).superRefine((value, ctx) => {
    const text = typeof value === 'number' ? `${value}` : value.trim();
    if (text === '') return;
    const num = Number(text);
    if (!Number.isFinite(num) || num < 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label}不能是负数` });
      return;
    }
    if (integer && !Number.isInteger(num)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label}必须是整数` });
    }
  });

/** 录入对账表单：厂商秒数 / 费用留空 = 没有抄到（提交为 null） */
export const reconciliationFormSchema = z.object({
  period: reconciliationPeriodField,
  providerKind: z.string().trim().min(1, '请选择厂商'),
  reportedSeconds: reconciliationNumberField('厂商秒数', { integer: true }),
  reportedCost: reconciliationNumberField('厂商费用'),
  note: z.string().refine((value) => value.trim().length <= 1024, '备注不能超过 1024 个字符'),
});

export type ReconciliationFormInput = z.input<typeof reconciliationFormSchema>;
