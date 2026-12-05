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

/** 操作日志统计的日期范围：原路由 schema 就不区分"昨天"，保持不变 */
const logStatsDateRangeSchema = enumOf(['all', 'today', 'week', 'month'], '无效的日期范围');

export const SESSION_SORT_FIELDS = ['created_at', 'duration', 'credits_used', 'updated_at', 'start_time'] as const;

const SESSION_LIST_SORT_FIELDS = ['', ...SESSION_SORT_FIELDS] as const;
const SESSION_LIST_ORDERS = ['', 'asc', 'desc'] as const;
const SESSION_LIST_STATUSES = ['', 'active', 'ended', 'error'] as const;
const SORT_ORDERS = ['asc', 'desc'] as const;
const STORAGE_CLEANUP_TYPES = ['sessions', 'shared', 'all'] as const;

// 会话 id 参数（路由用）。common.schema.ts 的 sessionIdParamSchema 由另一位同学维护，这里先定义一份自用
export const sessionIdParamInputSchema = z.object({
  id: z.string().min(1),
});

// 会话 id 参数：session id 由 uuidv4() 生成
export const sessionIdParamSchema = sessionIdParamInputSchema.extend({
  id: z.string().uuid('无效的会话 ID'),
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

export type SessionIdParam = z.infer<typeof sessionIdParamSchema>;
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
});

// 操作日志列表查询参数：page 夹到 ≥1，limit 夹到 1..100（沿用原来的夹紧规则）
export const operationLogListQuerySchema = operationLogListQueryInputSchema.extend({
  page: clampedIntField(1, PAGE_INT_MESSAGE, (n) => Math.max(1, n)),
  limit: clampedIntField(20, LIMIT_INT_MESSAGE, (n) => Math.min(MAX_BATCH_SIZE, Math.max(1, n))),
  action: z.string().max(100, '操作类型不能超过 100 个字符').optional(),
  startDate: dateStringSchema.optional(),
  endDate: dateStringSchema.optional(),
  dateRange: sessionDateRangeSchema.optional(),
});

// 操作日志统计查询参数（路由用）
export const operationLogStatsQueryInputSchema = z.object({
  dateRange: z.string().optional(),
});

// 操作日志统计查询参数：取值沿用原路由 schema（统计不区分"昨天"）
export const operationLogStatsQuerySchema = operationLogStatsQueryInputSchema.extend({
  dateRange: logStatsDateRangeSchema.optional(),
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
