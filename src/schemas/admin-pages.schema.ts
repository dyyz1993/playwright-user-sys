import { z } from 'zod';

/**
 * 管理后台 EJS 页面的入参。
 *
 * 约定：users / logs / credits / machines 页的 page、limit 仍是字符串，夹紧逻辑留在各自的
 * controller 里（Math.max / Math.min），这里只做类型和长度兜底；sessions 页原来没有 NaN 保护，
 * 所以在 schema 里直接转成带边界的数字。
 */

const PAGE_RANGE = ['today', 'yesterday', 'week', 'month'] as const;

/** 分页参数的兜底：非数字 / 越界的值由 controller 夹紧，这里只挡明显不是页码的超长串 */
const pageStringSchema = z.string().max(32, '页码格式无效');
const limitStringSchema = z.string().max(32, '每页条数格式无效');

const orderSchema = z.enum(['asc', 'desc'], { errorMap: () => ({ message: '无效的排序方向' }) });

const dateRangeSchema = z.enum(['all', ...PAGE_RANGE], { errorMap: () => ({ message: '无效的时间范围' }) });

const dateLikeSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/, '日期格式无效');

const searchSchema = z.string().max(200, '搜索关键字过长');

/** 把 query 串转成 >= 1 的整数页码；NaN / 小于 1 一律回到 1 */
const pageNumberSchema = z.coerce
  .number({ invalid_type_error: '页码格式无效' })
  .int('页码格式无效')
  .transform((value) => (value < 1 ? 1 : value));

const limitNumberSchema = z.coerce
  .number({ invalid_type_error: '每页条数格式无效' })
  .int('每页条数格式无效')
  .transform((value) => Math.min(100, Math.max(1, value)));

// ---------- 用户管理 ----------
export const adminUsersPageQuerySchema = z.object({
  page: pageStringSchema.optional(),
  limit: limitStringSchema.optional(),
  role: z.enum(['admin', 'user'], { errorMap: () => ({ message: '无效的角色' }) }).optional(),
  status: z.enum(['active', 'inactive'], { errorMap: () => ({ message: '无效的状态' }) }).optional(),
  // 与 UserModel.USER_SORT_COLUMNS 一致
  sort: z
    .enum(['id', 'username', 'email', 'role', 'status', 'credits', 'created_at', 'updated_at'], {
      errorMap: () => ({ message: '无效的排序字段' }),
    })
    .optional(),
  order: orderSchema.optional(),
  search: searchSchema.optional(),
});

// ---------- 会话管理 ----------
export const adminSessionsPageQuerySchema = z.object({
  page: pageNumberSchema.optional(),
  limit: limitNumberSchema.optional(),
  status: z.enum(['active', 'ended', 'error'], { errorMap: () => ({ message: '无效的状态' }) }).optional(),
  userId: z
    .string()
    .regex(/^[1-9]\d{0,15}$/, '无效的用户 ID')
    .transform(Number)
    .optional(),
  startDate: dateLikeSchema.optional(),
  endDate: dateLikeSchema.optional(),
  dateRange: dateRangeSchema.optional(),
  // 与 SessionModel.paginateSorted 的 validSortFields 一致
  sort: z
    .enum(['created_at', 'duration', 'credits_used', 'updated_at', 'start_time'], {
      errorMap: () => ({ message: '无效的排序字段' }),
    })
    .optional(),
  order: orderSchema.optional(),
  search: searchSchema.optional(),
});

// ---------- 操作日志 ----------
export const adminLogsPageQuerySchema = z.object({
  page: pageStringSchema.optional(),
  limit: limitStringSchema.optional(),
  // 日志里的 action 种类是开放的（页面对未知 action 有兜底展示），不收成枚举，只限长度
  action: z.string().max(100, '操作类型过长').optional(),
  dateRange: dateRangeSchema.optional(),
});

// ---------- 积分历史 ----------
export const adminCreditsPageQuerySchema = z.object({
  page: pageStringSchema.optional(),
  limit: limitStringSchema.optional(),
  dateRange: dateRangeSchema.optional(),
});

// ---------- 机器管理 ----------
export const adminMachinesPageQuerySchema = z.object({
  status: z.enum(['online', 'offline'], { errorMap: () => ({ message: '无效的状态' }) }).optional(),
});

/** machine id 是注册时带来的字符串（uuid 或安全字符），不是数字 */
export const adminMachineIdParamSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, '无效的机器 ID'),
});

/** 会话 id 是 uuid：不合法的必然查不到，按"会话不存在"处理 */
export const adminSessionIdParamSchema = z.object({
  id: z.string().uuid('无效的会话 ID'),
});

// ---------- 登录 / viewer ----------
const loginFieldSchema = z
  .string(
    // 缺字段 / 类型不对（比如传了数字）都按"不能为空"处理，沿用页面原来的提示
    { required_error: '用户名和密码不能为空', invalid_type_error: '用户名和密码不能为空' }
  )
  .min(1, '用户名和密码不能为空')
  .max(255, '用户名或密码过长');

export const adminLoginBodySchema = z.object({
  username: loginFieldSchema,
  password: loginFieldSchema,
});

/** viewer 页面按 sessionId 取会话，会话 id 是 uuid */
export const viewerQuerySchema = z.object({
  sessionId: z.string().uuid('无效的 sessionId').optional(),
});

export type AdminUsersPageQuery = z.infer<typeof adminUsersPageQuerySchema>;
export type AdminSessionsPageQuery = z.infer<typeof adminSessionsPageQuerySchema>;
export type AdminLogsPageQuery = z.infer<typeof adminLogsPageQuerySchema>;
export type AdminCreditsPageQuery = z.infer<typeof adminCreditsPageQuerySchema>;
export type AdminMachinesPageQuery = z.infer<typeof adminMachinesPageQuerySchema>;
export type AdminLoginBody = z.infer<typeof adminLoginBodySchema>;
export type ViewerQuery = z.infer<typeof viewerQuerySchema>;
