import { z } from 'zod';
import { UserRole, UserStatus } from '@shared/types/index.js';
import { successResponseSchema, paginatedResponseSchema, MAX_RECHARGE_AMOUNT } from './common.schema.js';

/** 管理后台批量操作的数量上限（用户 / 机器 ID 列表） */
export const MAX_BATCH_SIZE = 100;

/** 正整数 ID（请求体里的 JSON 数字），文案带上字段名方便管理员定位 */
export function positiveIntSchema(field: string) {
  const mustBeInt = `${field}必须是整数`;
  return z
    .number({ invalid_type_error: mustBeInt, required_error: `${field}不能为空` })
    .int(mustBeInt)
    .positive(`${field}必须是正整数`);
}

/** 带中文文案的枚举（Zod 默认的枚举报错是英文） */
export function enumOf<T extends readonly [string, ...string[]]>(values: T, message: string) {
  // z.enum 只接受可变元组类型；映射成可变元组只是为了过类型，运行时不会改动入参
  type Writable = { [K in keyof T]: T[K] };
  return z.enum(values as Writable, { errorMap: () => ({ message }) });
}

// 管理员登录请求模式
export const adminLoginRequestSchema = z.object({
  username: z.string().min(1).max(50),
  password: z.string().min(1),
});

// 管理员登录响应模式
export const adminLoginResponseSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: z.object({
    id: z.number(),
    username: z.string(),
    role: z.string(),
    token: z.string(),
  }),
});

// 仪表盘统计数据模式
export const dashboardStatsSchema = z.object({
  totalUsers: z.number(),
  activeUsers: z.number(),
  newUsers: z.number(),
  totalMachines: z.number(),
  onlineMachines: z.number(),
  totalSessions: z.number(),
  activeSessions: z.number(),
  totalCredits: z.number(),
  usedCredits: z.number(),
});

// 仪表盘统计响应模式
export const dashboardStatsResponseSchema = successResponseSchema(dashboardStatsSchema);

// 管理员创建用户请求模式
export const adminCreateUserRequestSchema = z.object({
  username: z
    .string()
    .min(3)
    .max(50)
    .regex(/^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/, '用户名只能包含字母、数字、下划线、横线和中文'),
  password: z
    .string()
    .min(8)
    .max(100)
    .regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/, '密码必须至少8个字符，包含大小写字母和数字'),
  email: z.string().email().optional(),
  role: z.enum([UserRole.ADMIN, UserRole.USER]).optional(),
  credits: z.number().int().min(0).optional(),
});

// 管理员创建用户响应模式
export const adminCreateUserResponseSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: z.object({
    id: z.number(),
    username: z.string(),
    email: z.string().nullable(),
    role: z.string(),
    status: z.string(),
    credits: z.number(),
    api_key: z.string(),
  }),
});

// 管理员获取用户响应模式
export const adminGetUserResponseSchema = z.object({
  success: z.boolean(),
  data: z.object({
    id: z.number(),
    username: z.string(),
    email: z.string().nullable(),
    role: z.string(),
    status: z.string(),
    credits: z.number(),
    webhook_url: z.string().nullable(),
    // 是否允许使用云端浏览器（云端浏览器池化调度；默认 false）
    allow_cloud: z.boolean(),
    created_at: z.string().or(z.date()),
  }),
});

// 管理员更新用户时 email / webhook_url 支持传空串清空（与 PUT /api/users/me 同口径），不传则不修改
const emptyToNull = (val: string) => (val === '' ? null : val);

const adminEmailInputSchema = z.union([z.literal(''), z.string().max(254).email('邮箱格式不正确')]);
const adminEmailSchema = adminEmailInputSchema.transform(emptyToNull);

const adminWebhookUrlInputSchema = z.union([
  z.literal(''),
  z
    .string()
    .max(255, 'webhook_url 最长 255 个字符')
    .url('webhook_url 必须是合法的 URL')
    .refine((val) => /^https?:\/\//i.test(val), 'webhook_url 必须是 http(s) 地址'),
]);
const adminWebhookUrlSchema = adminWebhookUrlInputSchema.transform(emptyToNull);

// 管理员更新用户请求模式（路由用：不带 transform，放行空串与 null 表示清空）
export const adminUpdateUserInputSchema = z.object({
  email: adminEmailInputSchema.nullable().optional(),
  role: z.enum([UserRole.ADMIN, UserRole.USER]).optional(),
  status: z.enum([UserStatus.ACTIVE, UserStatus.INACTIVE]).optional(),
  webhook_url: adminWebhookUrlInputSchema.nullable().optional(),
  // 是否允许使用云端浏览器：布尔，不传不修改
  allowCloud: z.boolean().optional(),
  password: z
    .string()
    .min(8)
    .max(100)
    .regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/, '密码必须至少8个字符，包含大小写字母和数字')
    .optional(),
});

// 管理员更新用户请求模式（handler parse 用：空串归一成 null）
export const adminUpdateUserRequestSchema = z.object({
  email: adminEmailSchema.nullable().optional(),
  role: z.enum([UserRole.ADMIN, UserRole.USER]).optional(),
  status: z.enum([UserStatus.ACTIVE, UserStatus.INACTIVE]).optional(),
  webhook_url: adminWebhookUrlSchema.nullable().optional(),
  allowCloud: z.boolean().optional(),
  password: z
    .string()
    .min(8)
    .max(100)
    .regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/, '密码必须至少8个字符，包含大小写字母和数字')
    .optional(),
});

// 管理员更新用户响应模式
export const adminUpdateUserResponseSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: z.object({
    id: z.number(),
    username: z.string(),
    email: z.string().nullable(),
    role: z.string(),
    status: z.string(),
    credits: z.number(),
    webhook_url: z.string().nullable(),
    allow_cloud: z.boolean(),
  }),
});

// 管理员删除用户响应模式
export const adminDeleteUserResponseSchema = z.object({
  success: z.boolean(),
  message: z.string(),
});

/** 点数金额：正整数且不超过单次充值上限。文案沿用接口原来的 400 文案 */
const INVALID_AMOUNT_MESSAGE = '无效的点数金额';
const creditAmountSchema = z
  .number({
    invalid_type_error: INVALID_AMOUNT_MESSAGE,
    required_error: INVALID_AMOUNT_MESSAGE,
  })
  .int(INVALID_AMOUNT_MESSAGE)
  .positive(INVALID_AMOUNT_MESSAGE)
  .max(MAX_RECHARGE_AMOUNT, '单次充值金额不能超过 1,000,000');

// 管理员添加点数请求模式（路由用：只管形状和类型，越界由 handler 里的完整版报出具体文案）
export const adminAddCreditsInputSchema = z.object({
  amount: z.number(),
  reason: z.string().optional(),
});

// 管理员添加点数请求模式
export const adminAddCreditsRequestSchema = z.object({
  amount: creditAmountSchema,
  reason: z.string().optional(),
});

// 批量操作的用户 ID 列表：元素为正整数，1..100 个
const userIdListSchema = (emptyMessage: string) =>
  z
    .array(positiveIntSchema('用户 ID'))
    .min(1, emptyMessage)
    .max(MAX_BATCH_SIZE, `一次最多操作 ${MAX_BATCH_SIZE} 个用户`);

// 用户导出查询参数模式（路由用）。role / status 为空串表示"不过滤"，和页面的下拉框一致
export const adminUserExportQueryInputSchema = z.object({
  search: z.string().optional(),
  role: z.string().optional(),
  status: z.string().optional(),
});

const EXPORT_ROLES = ['admin', 'user', ''] as const;
const EXPORT_STATUSES = ['active', 'inactive', ''] as const;

// 用户导出查询参数模式
export const adminUserExportQuerySchema = adminUserExportQueryInputSchema.extend({
  search: z.string().max(200, '搜索关键字不能超过 200 个字符').optional(),
  role: enumOf(EXPORT_ROLES, '无效的角色筛选值').optional(),
  status: enumOf(EXPORT_STATUSES, '无效的状态筛选值').optional(),
});

// 批量删除用户请求模式（路由用）
export const adminBatchDeleteUsersInputSchema = z.object({
  userIds: z.array(z.number()),
});

// 批量删除用户请求模式
export const adminBatchDeleteUsersSchema = z.object({
  userIds: userIdListSchema('请提供要删除的用户 ID 列表'),
});

// 批量充值请求模式（路由用）
export const adminBatchRechargeInputSchema = z.object({
  userIds: z.array(z.number()),
  credits: z.number(),
  reason: z.string().optional(),
});

// 批量充值请求模式
export const adminBatchRechargeSchema = z.object({
  userIds: userIdListSchema('请提供要充值的用户 ID 列表'),
  credits: creditAmountSchema,
  reason: z.string().max(500, '充值原因不能超过 500 个字符').optional(),
});

// 管理员添加点数响应模式
export const adminAddCreditsResponseSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: z.object({
    id: z.number(),
    username: z.string(),
    credits: z.number(),
  }),
});

// 用户列表查询参数模式
export const userListQuerySchema = z.object({
  page: z.string().optional(),
  limit: z.string().optional(),
  sort: z.enum(['username', 'email', 'created_at', 'credits', 'id']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  search: z.string().optional(),
  role: z.enum(['admin', 'user']).optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

// 用户列表响应模式：items 收紧为处理器实际返回的具名字段（05 第 3.3 节 + B-02 补 has_api_key），
// 绝不返回 api_key 本身（01 第 11 节）
const adminUserListItemSchema = z.object({
  id: z.number(),
  username: z.string(),
  // 列表数据没设置 email 时本来就是 null，如实声明（第 2.2 节）
  email: z.string().nullable(),
  role: z.string(),
  status: z.string(),
  credits: z.number(),
  created_at: z.string(),
  has_api_key: z.boolean(),
  // 是否允许使用云端浏览器（云端浏览器池化调度）
  allow_cloud: z.boolean(),
});
export const adminGetUsersResponseSchema = paginatedResponseSchema(adminUserListItemSchema);

export type AdminLoginRequest = z.infer<typeof adminLoginRequestSchema>;
export type AdminLoginResponse = z.infer<typeof adminLoginResponseSchema>;
export type DashboardStats = z.infer<typeof dashboardStatsSchema>;
export type AdminCreateUserRequest = z.infer<typeof adminCreateUserRequestSchema>;
export type AdminUpdateUserRequest = z.infer<typeof adminUpdateUserRequestSchema>;
export type AdminAddCreditsRequest = z.infer<typeof adminAddCreditsRequestSchema>;
export type AdminUserExportQuery = z.infer<typeof adminUserExportQuerySchema>;
export type AdminBatchDeleteUsersRequest = z.infer<typeof adminBatchDeleteUsersSchema>;
export type AdminBatchRechargeRequest = z.infer<typeof adminBatchRechargeSchema>;
export type UserListQuery = z.infer<typeof userListQuerySchema>;
