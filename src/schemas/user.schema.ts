import { z } from 'zod';
import { UserRole, UserStatus } from '@shared/types/index.js';
import { successResponseSchema, timestampSchema, MAX_RECHARGE_AMOUNT } from './common.schema.js';

// 用户基本信息模式
export const userBaseSchema = z.object({
  id: z.number(),
  username: z.string(),
  email: z.string().nullable(),
  role: z.string(),
  status: z.string(),
});

// 用户详细信息模式
export const userDetailSchema = userBaseSchema.extend({
  credits: z.number(),
  webhook_url: z.string().nullable(),
  api_key: z.string().nullable(),
  created_at: timestampSchema,
});

// 登录请求模式
export const loginRequestSchema = z.object({
  username: z.string().min(1).max(50),
  password: z.string().min(1),
});

// 登录响应模式
export const loginResponseSchema = successResponseSchema(
  z.object({
    user: userBaseSchema.extend({
      credits: z.number(),
    }),
    token: z.string(),
  })
);

// 当前用户信息响应模式
// api_key 不再随 /api/auth/me 下发（旧个人资料页已下线，新后台按需走 GET /api/users/me/api-key 和 GET /api/users/{id}）
export const currentUserResponseSchema = successResponseSchema(
  z.object({
    user: userDetailSchema.omit({ status: true, api_key: true }),
  })
);

// 创建用户请求模式
export const createUserRequestSchema = z.object({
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
  status: z.enum([UserStatus.ACTIVE, UserStatus.INACTIVE, UserStatus.SUSPENDED]).optional(),
  credits: z.number().int().min(0).optional(),
  webhook_url: z.string().url().optional().nullable(),
});

// 创建用户响应模式
export const createUserResponseSchema = successResponseSchema(userDetailSchema.omit({ created_at: true }));

// 更新用户请求模式
export const updateUserRequestSchema = z.object({
  password: z
    .string()
    .min(8)
    .max(100)
    .regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/, '密码必须至少8个字符，包含大小写字母和数字')
    .optional(),
  email: z.string().email().optional(),
  status: z.enum([UserStatus.ACTIVE, UserStatus.INACTIVE, UserStatus.SUSPENDED]).optional(),
  webhook_url: z.string().url().optional().nullable(),
});

// 以下两条是普通用户改自己资料的接口。与管理员接口（createUserRequestSchema / updateUserRequestSchema）不同，
// 个人资料页的表单两个框永远都会提交：没填时发的是空串。所以空串表示"清空"，归一成 null 落库。

const emptyToNull = (val: string) => (val === '' ? null : val);

const emailInputSchema = z.union([z.literal(''), z.string().max(254).email('邮箱格式不正确')]);
const emailSchema = emailInputSchema.transform(emptyToNull);

// webhook_url 会被服务端主动 POST，只允许 http(s)，挡掉 file:// gopher:// 这类协议
// 长度上限对齐列宽（users.webhook_url 是 varchar(255)）：超长值以前会落成数据库报错 500
const webhookUrlInputSchema = z.union([
  z.literal(''),
  z
    .string()
    .max(255, 'webhook_url 最长 255 个字符')
    .url('webhook_url 必须是合法的 URL')
    .refine((val) => /^https?:\/\//i.test(val), 'webhook_url 必须是 http(s) 地址'),
]);
const webhookUrlSchema = webhookUrlInputSchema.transform(emptyToNull);

// PUT /api/users/me：路由层 schema（不带 transform，给 zodToRequestSchema 用）
export const updateProfileInputSchema = z.object({
  email: emailInputSchema.nullable().optional(),
  webhook_url: webhookUrlInputSchema.nullable().optional(),
});

// PUT /api/users/me：handler 里 parse 用（空串归一成 null）
export const updateProfileRequestSchema = z.object({
  email: emailSchema.nullable().optional(),
  webhook_url: webhookUrlSchema.nullable().optional(),
});

// PUT /api/users/me/password：新密码沿用创建用户时的密码强度规则
export const changePasswordRequestSchema = z.object({
  current_password: z.string().min(1, '当前密码不能为空').max(512),
  new_password: z
    .string()
    .min(8, '密码必须至少8个字符，包含大小写字母和数字')
    .max(100)
    .regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/, '密码必须至少8个字符，包含大小写字母和数字'),
});

// 更新用户响应模式
export const updateUserResponseSchema = successResponseSchema(
  userDetailSchema.omit({ api_key: true, created_at: true })
);

// 重置 API Key 响应模式
export const resetApiKeyResponseSchema = successResponseSchema(
  z.object({
    api_key: z.string(),
  })
);

// 添加点数请求模式
export const addCreditsRequestSchema = z.object({
  amount: z.number().int().positive().max(MAX_RECHARGE_AMOUNT, '单次充值金额不能超过 1,000,000'),
});

// 添加点数响应模式
export const addCreditsResponseSchema = successResponseSchema(
  z.object({
    id: z.number(),
    username: z.string(),
    credits: z.number(),
  })
);

// 用户列表项模式
export const userListItemSchema = userBaseSchema.extend({
  credits: z.number(),
  api_key: z.string().nullable(),
  created_at: timestampSchema,
});

export type UserBase = z.infer<typeof userBaseSchema>;
export type UserDetail = z.infer<typeof userDetailSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type LoginResponse = z.infer<typeof loginResponseSchema>;
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;
export type CreateUserResponse = z.infer<typeof createUserResponseSchema>;
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;
export type UpdateUserResponse = z.infer<typeof updateUserResponseSchema>;
export type ResetApiKeyResponse = z.infer<typeof resetApiKeyResponseSchema>;
export type AddCreditsRequest = z.infer<typeof addCreditsRequestSchema>;
export type AddCreditsResponse = z.infer<typeof addCreditsResponseSchema>;
export type UserListItem = z.infer<typeof userListItemSchema>;
