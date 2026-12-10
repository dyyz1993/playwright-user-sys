import { z } from 'zod';
import { MAX_BATCH_SIZE, enumOf, positiveIntSchema } from './admin.schema.js';
import { safeIdSchema } from './admin-machine.schema.js';

/** 会话批量操作的数量上限。会话页一页最多几十条，"全选后结束"留足余量 */
export const MAX_SESSION_BATCH_SIZE = 500;

/** 普通列表每页条数上限（原来没有上限，这里取明显够用的宽值） */
export const MAX_PAGE_SIZE = 500;

/** cleanup-all 可清理的最大天数（约 10 年） */
export const MAX_CLEANUP_DAYS = 3650;

/** 测试数据一次最多生成的条数 */
export const MAX_TEST_DATA_COUNT = 50;

const PAGE_INT_MESSAGE = '页码必须是整数';
const LIMIT_INT_MESSAGE = '每页条数必须是整数';

/** 页码：正整数，缺省取接口原来的默认值 */
const pageField = (defaultValue: number) =>
  z.coerce
    .number({ invalid_type_error: PAGE_INT_MESSAGE, required_error: PAGE_INT_MESSAGE })
    .int(PAGE_INT_MESSAGE)
    .min(1, '页码必须大于等于 1')
    .default(defaultValue);

/** 每页条数：1..max 的整数，缺省取接口原来的默认值 */
const limitField = (defaultValue: number, max: number) =>
  z.coerce
    .number({ invalid_type_error: LIMIT_INT_MESSAGE, required_error: LIMIT_INT_MESSAGE })
    .int(LIMIT_INT_MESSAGE)
    .min(1, '每页条数必须大于等于 1')
    .max(max, `每页条数不能超过 ${max}`)
    .default(defaultValue);

/**
 * 页码 / 每页条数：先要求是整数，再夹紧到 1..max。
 * 操作日志列表原来就是 Math.max / Math.min 夹紧的，这里保持不变，不把越界值变成 400
 */
const clampedIntField = (defaultValue: number, message: string, clamp: (_value: number) => number) =>
  z.coerce
    .number({ invalid_type_error: message, required_error: message })
    .int(message)
    .transform(clamp)
    .default(defaultValue);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** 日历上真实存在的日期（new Date('2026-02-30') 不会报错，只会顺延到 3 月，所以要回比对） */
function isRealDate(datePart: string): boolean {
  const time = new Date(`${datePart}T00:00:00Z`).getTime();
  // 月份 13、日期 32 这类值 new Date 直接给出 Invalid Date，不能拿去 toISOString()
  if (Number.isNaN(time)) return false;
  return new Date(time).toISOString().startsWith(datePart);
}

/**
 * 日期串：YYYY-MM-DD，或带时区的 ISO 时间。
 * 页面的日期输入框发的是 YYYY-MM-DD；以前这里只有 new Date(x)，任何字符串都能过
 */
export const dateStringSchema = z.string().refine((value) => {
  if (DATE_RE.test(value)) return isRealDate(value);
  if (!DATETIME_RE.test(value)) return false;
  return isRealDate(value.slice(0, 10));
}, '日期格式无效，应为 YYYY-MM-DD 或 ISO 8601 时间');

/** 空串表示"不过滤"，和页面下拉框的"全部"选项一致 */
const optionalPositiveInt = (field: string) =>
  z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce
      .number({ invalid_type_error: `${field}必须是整数` })
      .int(`${field}必须是整数`)
      .positive(`${field}必须是正整数`)
      .optional()
  );

// ---------- 会话 ----------

/** 日期范围快捷选项：与 sessions.ejs / logs.ejs 下拉框的 option value 一致 */
const sessionDateRangeSchema = enumOf(['all', 'today', 'yesterday', 'week', 'month'], '无效的日期范围');

/** 操作日志统计的日期范围：B-02 起与列表一致，支持 yesterday */
const logStatsDateRangeSchema = enumOf(['all', 'today', 'yesterday', 'week', 'month'], '无效的日期范围');

export const SESSION_SORT_FIELDS = ['created_at', 'duration', 'credits_used', 'updated_at', 'start_time'] as const;

const SESSION_LIST_SORT_FIELDS = ['', ...SESSION_SORT_FIELDS] as const;
const SESSION_LIST_ORDERS = ['', 'asc', 'desc'] as const;
const SESSION_LIST_STATUSES = ['', 'active', 'ended', 'error'] as const;
const SORT_ORDERS = ['asc', 'desc'] as const;
const STORAGE_CLEANUP_TYPES = ['sessions', 'shared', 'all'] as const;

// 会话 id 参数（路由层用）：只要求非空。uuid 格式在 handler 里用 common.schema.ts 的 sessionIdParamSchema 卡，
// 这样管理员能看到本接口自己的具体文案，而不是路由层的通用提示
export const sessionIdParamInputSchema = z.object({
  id: z.string().min(1),
});

const sessionIdsSchema = (emptyMessage: string) =>
  z
    .array(safeIdSchema)
    .min(1, emptyMessage)
    .max(MAX_SESSION_BATCH_SIZE, `一次最多操作 ${MAX_SESSION_BATCH_SIZE} 个会话`);

// 批量结束会话 / 刷新会话状态请求模式（路由用）
export const sessionIdsBodyInputSchema = z.object({
  sessionIds: z.array(z.string()),
});

// 批量结束会话请求模式
export const batchReleaseBodySchema = z.object({
  sessionIds: sessionIdsSchema('请提供要结束的会话 ID 列表'),
});

// 刷新会话状态请求模式
export const refreshSessionStatusBodySchema = z.object({
  sessionIds: sessionIdsSchema('请提供要刷新的会话 ID 列表'),
});

// 分页查询参数（路由用）：查询串里的数字靠 Ajv 的 coerceTypes 转成 number
const pageQueryInputSchema = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
});

// 某个用户的会话列表查询参数（路由用）
export const userSessionsQueryInputSchema = pageQueryInputSchema;

// 某个用户的会话列表查询参数：缺省第 1 页、每页 10 条
export const userSessionsQuerySchema = pageQueryInputSchema.extend({
  page: pageField(1),
  limit: limitField(10, MAX_PAGE_SIZE),
});

// 会话列表查询参数（路由用）
export const sessionListQueryInputSchema = pageQueryInputSchema.extend({
  sort: z.string().optional(),
  order: z.string().optional(),
  status: z.string().optional(),
  userId: z.union([z.literal(''), z.coerce.number()]).optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  dateRange: z.string().optional(),
  search: z.string().optional(),
  machineId: z.string().max(128).optional(),
});

// 会话列表查询参数：sort / order 取值与 session-paginate 模型的白名单一致，status 与页面下拉框一致
export const sessionListQuerySchema = sessionListQueryInputSchema.extend({
  page: pageField(1),
  limit: limitField(20, MAX_PAGE_SIZE),
  sort: enumOf(SESSION_LIST_SORT_FIELDS, '无效的排序字段').optional(),
  order: enumOf(SESSION_LIST_ORDERS, '无效的排序方向').optional(),
  status: enumOf(SESSION_LIST_STATUSES, '无效的会话状态').optional(),
  userId: optionalPositiveInt('用户 ID'),
  startDate: dateStringSchema.optional(),
  endDate: dateStringSchema.optional(),
  dateRange: sessionDateRangeSchema.optional(),
  // 搜索词：会话 ID 前缀匹配，或所属用户的用户名 / 邮箱包含关键字；空串按「不传」处理（路由层归一）
  search: z.string().trim().max(64, '搜索词不能超过 64 个字符').optional(),
  machineId: z.string().max(128).optional(),
});

// 会话统计查询参数（路由用）
export const sessionStatsQueryInputSchema = z.object({
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  dateRange: z.string().optional(),
});

// 会话统计查询参数
export const sessionStatsQuerySchema = sessionStatsQueryInputSchema.extend({
  startDate: dateStringSchema.optional(),
  endDate: dateStringSchema.optional(),
  dateRange: sessionDateRangeSchema.optional(),
});

export type BatchReleaseBody = z.infer<typeof batchReleaseBodySchema>;
export type RefreshSessionStatusBody = z.infer<typeof refreshSessionStatusBodySchema>;
export type UserSessionsQuery = z.infer<typeof userSessionsQuerySchema>;
export type SessionListQuery = z.infer<typeof sessionListQuerySchema>;
export type SessionStatsQuery = z.infer<typeof sessionStatsQuerySchema>;

// ---------- 操作日志 ----------

// 某个用户的操作日志查询参数（路由用）
export const userLogsQueryInputSchema = pageQueryInputSchema;

// 某个用户的操作日志查询参数：缺省第 1 页、每页 10 条
export const userLogsQuerySchema = pageQueryInputSchema.extend({
  page: pageField(1),
  limit: limitField(10, MAX_PAGE_SIZE),
});

// 操作日志列表查询参数（路由用）
export const operationLogListQueryInputSchema = pageQueryInputSchema.extend({
  action: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  dateRange: z.string().optional(),
  search: z.string().optional(),
});

// 操作日志列表查询参数：page 夹到 ≥1，limit 夹到 1..100（沿用原来的夹紧规则）
export const operationLogListQuerySchema = operationLogListQueryInputSchema.extend({
  page: clampedIntField(1, PAGE_INT_MESSAGE, (n) => Math.max(1, n)),
  limit: clampedIntField(20, LIMIT_INT_MESSAGE, (n) => Math.min(MAX_BATCH_SIZE, Math.max(1, n))),
  action: z.string().max(100, '操作类型不能超过 100 个字符').optional(),
  startDate: dateStringSchema.optional(),
  endDate: dateStringSchema.optional(),
  dateRange: sessionDateRangeSchema.optional(),
  // 搜索词：匹配管理员用户名、目标用户名、详情文本；空串按「不传」处理（路由层归一）
  search: z.string().trim().max(64, '搜索词不能超过 64 个字符').optional(),
});

// 操作日志统计查询参数（路由用）
export const operationLogStatsQueryInputSchema = z.object({
  dateRange: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
});

// 操作日志统计查询参数：B-02 起支持 yesterday 与起止日期，与列表同口径
export const operationLogStatsQuerySchema = operationLogStatsQueryInputSchema.extend({
  dateRange: logStatsDateRangeSchema.optional(),
  startDate: dateStringSchema.optional(),
  endDate: dateStringSchema.optional(),
});

export type UserLogsQuery = z.infer<typeof userLogsQuerySchema>;
export type OperationLogListQuery = z.infer<typeof operationLogListQuerySchema>;
export type OperationLogStatsQuery = z.infer<typeof operationLogStatsQuerySchema>;

// ---------- 存储 ----------

export const STORAGE_SORT_BY = ['totalSize', 'username', 'sessionsSize', 'sharedSize'] as const;

// 存储统计查询参数（路由用）
export const storageStatsQueryInputSchema = pageQueryInputSchema.extend({
  userId: z.union([z.literal(''), z.coerce.number()]).optional(),
  search: z.string().optional(),
  sortBy: z.string().optional(),
  sortOrder: z.string().optional(),
});

// 存储统计查询参数：缺省第 1 页、每页 20 条，排序取值与页面下拉框一致
export const storageStatsQuerySchema = storageStatsQueryInputSchema.extend({
  page: pageField(1),
  limit: limitField(20, MAX_PAGE_SIZE),
  userId: optionalPositiveInt('用户 ID'),
  search: z.string().max(200, '搜索关键字不能超过 200 个字符').optional(),
  sortBy: enumOf(STORAGE_SORT_BY, '无效的排序字段').optional(),
  sortOrder: enumOf(SORT_ORDERS, '无效的排序方向').optional(),
});

// 清理用户数据请求模式（路由用）
export const storageCleanupInputSchema = z.object({
  userIds: z.array(z.number()),
  type: z.string(),
});

// 清理用户数据请求模式
export const storageCleanupBodySchema = z.object({
  userIds: z
    .array(positiveIntSchema('用户 ID'))
    .min(1, '请提供要清理的用户 ID 列表')
    .max(MAX_BATCH_SIZE, `一次最多清理 ${MAX_BATCH_SIZE} 个用户`),
  type: enumOf(STORAGE_CLEANUP_TYPES, '无效的清理类型'),
});

// 清理过期数据请求模式（路由用）
export const storageCleanupAllInputSchema = z.object({
  days: z.number().optional(),
});

// 清理过期数据请求模式：days 为 1..3650 的整数，不传则由服务用默认值
export const storageCleanupAllBodySchema = z.object({
  days: z
    .number({ invalid_type_error: '清理天数必须是整数' })
    .int('清理天数必须是整数')
    .min(1, `清理天数必须在 1-${MAX_CLEANUP_DAYS} 之间`)
    .max(MAX_CLEANUP_DAYS, `清理天数必须在 1-${MAX_CLEANUP_DAYS} 之间`)
    .optional(),
});

export type StorageStatsQuery = z.infer<typeof storageStatsQuerySchema>;
export type StorageCleanupBody = z.infer<typeof storageCleanupBodySchema>;
export type StorageCleanupAllBody = z.infer<typeof storageCleanupAllBodySchema>;

// ---------- 测试数据 ----------

const testCountSchema = z
  .number({ invalid_type_error: '生成数量必须是整数', required_error: '生成数量必须是整数' })
  .int('生成数量必须是整数')
  .min(1, `生成数量必须在 1-${MAX_TEST_DATA_COUNT} 之间`)
  .max(MAX_TEST_DATA_COUNT, `生成数量必须在 1-${MAX_TEST_DATA_COUNT} 之间`)
  .default(1);

// 创建测试会话请求模式（路由用）
export const createTestSessionsInputSchema = z.object({
  count: z.number().optional(),
  user_id: z.number().optional(),
});

// 创建测试会话请求模式：count 缺省 1，user_id 缺省 1（沿用原来的兜底值）
export const createTestSessionsBodySchema = z.object({
  count: testCountSchema,
  user_id: z
    .number({ invalid_type_error: '用户 ID 必须是正整数' })
    .int('用户 ID 必须是正整数')
    .positive('用户 ID 必须是正整数')
    .default(1),
});

// 创建测试机器请求模式（路由用）
export const createTestMachinesInputSchema = z.object({
  count: z.number().optional(),
});

// 创建测试机器请求模式：count 缺省 1
export const createTestMachinesBodySchema = z.object({
  count: testCountSchema,
});

export type CreateTestSessionsBody = z.infer<typeof createTestSessionsBodySchema>;
export type CreateTestMachinesBody = z.infer<typeof createTestMachinesBodySchema>;

// ---------- 造数接口（端到端环境专用，见 routes/admin-api/test.routes.ts） ----------

/**
 * 端到端环境的造数入参：按字段原样插入，没给的字段用缺省值。
 * 字段口径与 03-验收标准/00-全局.md 第 3.2 节的 SeedData 一致。
 */

export const seedUserSchema = z.object({
  username: z.string().min(1).max(50),
  password: z.string().min(8).max(100).optional(), // 缺省时服务层生成一个合规密码
  role: z.enum(['admin', 'user']).default('user'),
  status: z.enum(['active', 'inactive', 'suspended']).default('active'),
  credits: z.number().int().min(0).default(0),
  email: z.string().email().nullable().optional(),
  created_at: z.string().datetime().optional(),
});

export const seedMachineSchema = z.object({
  id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
  hostname: z.string().min(1),
  ip: z.string().min(1), // 必填：machines.ip 是 NOT NULL、没有默认值，省略会 500
  status: z.enum(['online', 'offline']).default('offline'), // 不接受 busy：繁忙由列表接口按实例数推导
  instance_count: z.number().int().min(0).default(0),
  max_instances: z.number().int().min(0).default(10),
  last_seen: z.string().datetime().nullable().optional(),
  cpu_usage: z.number().min(0).max(100).default(0),
  memory_usage: z.number().min(0).max(100).default(0),
});

export const seedSessionSchema = z.object({
  user_id: z.number().int().positive(),
  machine_id: z.string().nullable().optional(),
  port: z.number().int().nullable().optional(),
  status: z.enum(['created', 'connected', 'disconnected', 'expired', 'error', 'completed']),
  start_time: z.string().datetime().optional(),
  end_time: z.string().datetime().nullable().optional(),
  created_at: z.string().datetime().optional(),
  last_activity: z.string().datetime().nullable().optional(),
  duration: z.number().int().min(0).default(0),
  credits_used: z.number().int().min(0).default(0),
  error_message: z.string().nullable().optional(),
  options: z.unknown().optional(), // 原样存入的 JSON
  screenshot_url: z.string().nullable().optional(),
});

export const seedCreditRowSchema = z.object({
  user_id: z.number().int().positive(),
  action: z.enum(['recharge', 'use', 'refund']),
  amount: z.number().int().positive(),
  balance_after: z.number().int(),
  description: z.string().max(500).optional(),
  created_at: z.string().datetime().optional(),
});

export const seedLogRowSchema = z.object({
  action: z.string().min(1).max(100),
  admin_id: z.number().int().positive().optional(), // 不传 = 当前登录的管理员
  target_user_id: z.number().int().nullable().optional(),
  details: z.unknown().optional(),
  created_at: z.string().datetime().optional(),
});

// 云端流水（PR-2c 端到端造数）：直接插 remote_browser_usage 行；tier / 放置 / 结束原因由用例给
export const seedCloudUsageRowSchema = z.object({
  session_id: z.string().min(1).max(64),
  user_id: z.number().int().positive(),
  machine_id: z.string().nullable().optional(),
  provider: z.string().min(1).max(64),
  provider_kind: z.string().min(1).max(64),
  provider_session_id: z.string().nullable().optional(),
  scheduling_tier: z.enum(['primary', 'overflow', 'fallback']).default('fallback'),
  placement: z.enum(['cloud_only', 'auto']).default('auto'),
  started_at: z.string().datetime(),
  // 重连过的段：segment_started_at 晚于 started_at（页面不直接展示，覆盖数据形状用）
  segment_started_at: z.string().datetime().optional(),
  ended_at: z.string().datetime().nullable().optional(),
  duration_seconds: z.number().int().min(0).default(0),
  end_reason: z
    .enum([
      'released',
      'disconnected',
      'idle_timeout',
      'activity_timeout',
      'remote_disconnected',
      'machine_offline',
      'expired',
      'swept',
    ])
    .nullable()
    .optional(),
  pricing_id: z.number().int().nullable().optional(),
  unit_price_per_hour: z.number().min(0).default(0.09),
  currency: z.string().min(1).max(8).default('USD'),
  billing_increment_seconds: z.number().int().min(1).default(1),
  free_daily_seconds: z.number().int().nullable().optional(),
  free_monthly_seconds: z.number().int().nullable().optional(),
  quota_reset_hour_utc: z.number().int().min(0).max(23).default(0),
  billable_seconds: z.number().int().min(0).default(0),
  estimated_cost: z.number().min(0).default(0),
  free_quota_seconds: z.number().int().min(0).default(0),
  charged_cost: z.number().min(0).default(0),
});

// 云端对账（PR-2c 端到端造数）：直接插 remote_usage_reconciliation 行；note 里带造数前缀以便清理
export const seedCloudReconciliationRowSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/),
  provider_kind: z.string().min(1).max(64),
  our_seconds: z.number().int().min(0).default(0),
  our_cost: z.number().min(0).default(0),
  reported_seconds: z.number().int().min(0).nullable().optional(),
  reported_cost: z.number().min(0).nullable().optional(),
  note: z.string().max(1024).optional(), // 清理按「note 以造数前缀开头」匹配，务必带上前缀
});

export const seedBodySchema = z.object({
  users: z.array(seedUserSchema).max(100).default([]),
  machines: z.array(seedMachineSchema).max(20).default([]),
  sessions: z.array(seedSessionSchema).max(500).default([]),
  creditHistory: z.array(seedCreditRowSchema).max(1000).default([]),
  operationLogs: z.array(seedLogRowSchema).max(1000).default([]),
  cloudUsage: z.array(seedCloudUsageRowSchema).max(500).default([]),
  cloudReconciliation: z.array(seedCloudReconciliationRowSchema).max(100).default([]),
  // 重置为默认价目种子（cloudflare / hyperbrowser 两家）：价目按 kind 唯一、属于全局配置，用例改完由种子重置回来
  cloudPricingReset: z.boolean().default(false),
});

export const seedDeleteQuerySchema = z.object({
  prefix: z.string().min(1).max(50).default('e2e_'),
});

export type SeedUserInput = z.infer<typeof seedUserSchema>;
export type SeedMachineInput = z.infer<typeof seedMachineSchema>;
export type SeedSessionInput = z.infer<typeof seedSessionSchema>;
export type SeedCreditRowInput = z.infer<typeof seedCreditRowSchema>;
export type SeedLogRowInput = z.infer<typeof seedLogRowSchema>;
export type SeedCloudUsageRowInput = z.infer<typeof seedCloudUsageRowSchema>;
export type SeedCloudReconciliationRowInput = z.infer<typeof seedCloudReconciliationRowSchema>;
export type SeedBody = z.infer<typeof seedBodySchema>;
export type SeedDeleteQuery = z.infer<typeof seedDeleteQuerySchema>;
