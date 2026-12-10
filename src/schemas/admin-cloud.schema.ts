import { z } from 'zod';
import { MAX_PAGE_SIZE } from './admin-api.schema.js';
import { enumOf } from './admin.schema.js';
import { SCHEDULING_TIER_VALUES } from './admin-machine.schema.js';
import { REMOTE_USAGE_END_REASONS } from '../shared/types/index.js';

/** 日历上真实存在的日期（new Date('2026-02-30') 不会报错，只会顺延到 3 月，所以要回比对） */
function isRealDateInput(value: string): boolean {
  const datePart = value.slice(0, 10);
  const time = new Date(`${datePart}T00:00:00Z`).getTime();
  if (Number.isNaN(time)) return false;
  return new Date(time).toISOString().startsWith(datePart);
}

/**
 * 日期串工厂：YYYY-MM-DD，或带时区的 ISO 时间。
 * 同一个 zod 实例不能在同一份查询 schema 里出现两次（from / to），
 * 否则 zod-to-json-schema 会给第二次出现生成 `#/properties/from` 这样的自引用，导出的 OpenAPI 里有失效 $ref，
 * 所以这里每次调用都返回一个新实例（校验口径与 admin-api.schema.ts 的 dateStringSchema 一致）。
 */
const cloudDateStringSchema = () =>
  z
    .string()
    .refine(
      (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value),
      '日期格式无效，应为 YYYY-MM-DD 或 ISO 8601 时间'
    )
    .refine(isRealDateInput, '日期格式无效，应为 YYYY-MM-DD 或 ISO 8601 时间');

/** 页码 / 每页条数：与后台其它列表同一约定（正整数，越界 400，缺省给默认值） */
const pageField = (defaultValue: number) =>
  z.coerce
    .number({ invalid_type_error: '页码必须是整数' })
    .int('页码必须是整数')
    .min(1, '页码必须大于等于 1')
    .default(defaultValue);

const limitField = (defaultValue: number, max: number) =>
  z.coerce
    .number({ invalid_type_error: '每页条数必须是整数' })
    .int('每页条数必须是整数')
    .min(1, '每页条数必须大于等于 1')
    .max(max, `每页条数不能超过 ${max}`)
    .default(defaultValue);

const optionalUserId = z.preprocess(
  (value) => (value === '' || value === undefined ? undefined : value),
  z.coerce.number().int('用户 ID 必须是整数').positive('用户 ID 必须是正整数').optional()
);

// ---------- 总览 ----------

/** GET /api/admin/cloud/overview 的查询参数（from / to 按 started_at 过滤，闭区间按日边界） */
export const cloudOverviewQueryInputSchema = z.object({
  from: cloudDateStringSchema().optional(),
  to: cloudDateStringSchema().optional(),
});

// ---------- 流水 ----------

/** 流水的放置方式：cloud_only 请求点名云端 / auto 系统兜底 */
const placementValues = ['cloud_only', 'auto'] as const;

/** GET /api/admin/cloud/usage 的查询参数（按开始时间倒序分页） */
export const cloudUsageQueryInputSchema = z.object({
  from: cloudDateStringSchema().optional(),
  to: cloudDateStringSchema().optional(),
  userId: optionalUserId,
  machineId: z.string().trim().max(128).optional(),
  provider: z.string().trim().max(64).optional(),
  providerKind: z.string().trim().max(64).optional(),
  endReason: enumOf(REMOTE_USAGE_END_REASONS, '无效的结束原因').optional(),
  placement: enumOf(placementValues, '无效的放置方式（可选: cloud_only / auto）').optional(),
  page: pageField(1),
  limit: limitField(20, MAX_PAGE_SIZE),
});

// ---------- 价目 ----------

/** PUT /api/admin/cloud/pricing/:kind 的路径参数 */
export const cloudPricingKindParamSchema = z.object({
  kind: z
    .string()
    .trim()
    .min(1, '价目 kind 不能为空')
    .max(64, '价目 kind 不能超过 64 个字符')
    .regex(/^[a-z0-9-]+$/i, '价目 kind 只能包含字母、数字和中划线'),
});

/** 价目改动的字段（upsert，只更新传入的字段；金额一律非负） */
const pricingPatchFields = {
  displayName: z.string().trim().min(1).max(128).optional(),
  currency: z.string().trim().min(1).max(8).optional(),
  pricePerHour: z.number().min(0, '单价不能为负数').max(1000000).optional(),
  billingIncrementSeconds: z.number().int('计费粒度必须是整数').min(1, '计费粒度至少 1 秒').max(86400).optional(),
  freeDailySeconds: z.number().int('每日免费额度必须是整数').min(0).nullable().optional(),
  freeMonthlySeconds: z.number().int('每月免费额度必须是整数').min(0).nullable().optional(),
  quotaResetHourUtc: z
    .number()
    .int('重置时刻必须是整数')
    .min(0, '重置时刻在 0..23 之间')
    .max(23, '重置时刻在 0..23 之间')
    .optional(),
  dailyBudgetSeconds: z.number().int('每日预算必须是整数').min(0).nullable().optional(),
  sourceUrl: z.string().trim().max(512).nullable().optional(),
  notes: z.string().max(1024).nullable().optional(),
};

/** PUT /api/admin/cloud/pricing/:kind 的请求体（路由 JSON Schema 用，无 transform） */
export const cloudPricingUpdateInputSchema = z.object(pricingPatchFields);

/** 服务层用的完整版：给全量字段的默认值（新建 kind 时补齐） */
export const cloudPricingUpdateSchema = cloudPricingUpdateInputSchema.transform((value) => ({
  displayName: value.displayName,
  currency: value.currency ?? 'USD',
  pricePerHour: value.pricePerHour ?? 0,
  billingIncrementSeconds: value.billingIncrementSeconds ?? 1,
  freeDailySeconds: value.freeDailySeconds ?? null,
  freeMonthlySeconds: value.freeMonthlySeconds ?? null,
  quotaResetHourUtc: value.quotaResetHourUtc ?? 0,
  dailyBudgetSeconds: value.dailyBudgetSeconds ?? null,
  sourceUrl: value.sourceUrl ?? null,
  notes: value.notes ?? null,
}));

// ---------- 对账 ----------

/** 对账期：YYYY-MM（月）或 YYYY-MM-DD（日），月 / 日都必须真实存在 */
export const reconciliationPeriodSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}(-\d{2})?$/, '对账期格式应为 YYYY-MM 或 YYYY-MM-DD')
  .refine((value) => {
    const time = new Date(`${value.slice(0, 10)}T00:00:00Z`).getTime();
    if (Number.isNaN(time)) return false;
    return new Date(time).toISOString().startsWith(value.slice(0, 10));
  }, '对账期的月份 / 日期不存在');

/** GET /api/admin/cloud/reconciliation 的查询参数 */
export const cloudReconciliationQueryInputSchema = z.object({
  period: reconciliationPeriodSchema.optional(),
});

/** POST /api/admin/cloud/reconciliation 的请求体（录入 / 更新某期某家的厂商数字） */
export const cloudReconciliationUpsertInputSchema = z.object({
  period: reconciliationPeriodSchema,
  providerKind: z.string().trim().min(1, 'provider kind 不能为空').max(64),
  reportedSeconds: z.number().int('厂商秒数必须是整数').min(0).nullable().optional(),
  reportedCost: z.number().min(0).nullable().optional(),
  note: z.string().max(1024).nullable().optional(),
});

// ---------- 响应 ----------

/** 金额字段的响应类型：定点数值（微元精度），响应 schema 里不写的字段会被过滤掉 */
export const cloudMoneySchema = z.number();

export const cloudUsageItemSchema = z.object({
  id: z.number(),
  sessionId: z.string(),
  userId: z.number(),
  username: z.string().nullable(),
  machineId: z.string().nullable(),
  machineHostname: z.string().nullable(),
  provider: z.string(),
  providerKind: z.string(),
  providerSessionId: z.string().nullable(),
  schedulingTier: enumOf(SCHEDULING_TIER_VALUES, '无效的调度档位'),
  placement: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  durationSeconds: z.number(),
  endReason: z.string().nullable(),
  currency: z.string(),
  unitPricePerHour: cloudMoneySchema,
  billingIncrementSeconds: z.number(),
  freeDailySeconds: z.number().nullable(),
  freeMonthlySeconds: z.number().nullable(),
  billableSeconds: z.number(),
  estimatedCost: cloudMoneySchema,
  freeQuotaSeconds: z.number(),
  chargedCost: cloudMoneySchema,
});

export const cloudUsageListResponseSchema = z.object({
  success: z.boolean(),
  data: z.object({
    items: z.array(cloudUsageItemSchema),
    total: z.number(),
    page: z.number(),
    limit: z.number(),
    totalPages: z.number(),
  }),
});

export const cloudPricingItemSchema = z.object({
  id: z.number(),
  providerKind: z.string(),
  displayName: z.string(),
  currency: z.string(),
  pricePerHour: cloudMoneySchema,
  billingIncrementSeconds: z.number(),
  freeDailySeconds: z.number().nullable(),
  freeMonthlySeconds: z.number().nullable(),
  quotaResetHourUtc: z.number(),
  dailyBudgetSeconds: z.number().nullable(),
  sourceUrl: z.string().nullable(),
  notes: z.string().nullable(),
  updatedAt: z.string(),
});

export const cloudReconciliationItemSchema = z.object({
  id: z.number(),
  period: z.string(),
  providerKind: z.string(),
  ourSeconds: z.number(),
  ourCost: cloudMoneySchema,
  reportedSeconds: z.number().nullable(),
  reportedCost: cloudMoneySchema.nullable(),
  // 差额 = our − reported（reported 缺失时为 null），正数 = 厂商认的比我们记的多
  differenceSeconds: z.number().nullable(),
  enteredBy: z.number().nullable(),
  note: z.string().nullable(),
  updatedAt: z.string(),
});
