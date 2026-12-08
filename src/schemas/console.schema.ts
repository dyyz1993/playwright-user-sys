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

/** GET /api/config 的运行时配置：只暴露端口与开关，绝不带密钥、内网地址或整个 env 对象 */
export const consoleConfigSchema = z.object({
  managerUrl: z.string().nullable(),
  grpcPort: z.number(),
  proxyPort: z.number(),
  demo: z.object({ enabled: z.boolean(), idleTimeoutSeconds: z.number() }),
  limits: z.object({
    maxUploadBytes: z.number(),
    maxRechargeAmount: z.number(),
    maxBatchUsers: z.number(),
    maxSessionBatch: z.number(),
  }),
});

export const consoleConfigResponseSchema = successResponseSchema(consoleConfigSchema);
