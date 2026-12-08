import { z } from 'zod';
import { UserRole } from '@shared/types/index.js';
import { successResponseSchema } from './common.schema.js';

/** 登录请求：约束与 adminLoginRequestSchema 对齐（用户名 1–50、密码非空），文案换成中文 */
export const consoleLoginBodySchema = z.object({
  username: z.string().min(1, '请输入用户名').max(50),
  password: z.string().min(1, '请输入密码'),
});

/** 登录成功后回给页面的用户字段：只有这三个，绝不带 token / api_key */
export const consoleUserSchema = z.object({
  id: z.number(),
  username: z.string(),
  role: z.enum([UserRole.ADMIN, UserRole.USER]),
});

export const consoleLoginResponseSchema = successResponseSchema(z.object({ user: consoleUserSchema }));

export const consoleLogoutResponseSchema = successResponseSchema(z.null());
