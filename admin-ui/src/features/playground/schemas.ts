import { z } from 'zod';
import { PLAYGROUND_ENDPOINTS } from './api';
import { DEFAULT_ENDPOINT_ID } from './constants';

const endpointIds = new Set(PLAYGROUND_ENDPOINTS.map((endpoint) => endpoint.id));

/**
 * /playground 的地址栏参数：
 * - ep：右栏显示哪个端点（目录里的 id）。不认识的值（目录以后删了某个端点，旧链接还在）回落到默认端点，不报错
 * - user：只在打开页面时用一次——自动打开「快速创建会话」并预选该用户，之后从地址栏里删掉
 */
export const playgroundParamsSchema = z.object({
  ep: z
    .string()
    .trim()
    .max(64)
    .refine((id) => endpointIds.has(id))
    .catch(DEFAULT_ENDPOINT_ID),
  user: z.coerce.number().int().min(1).optional().catch(undefined),
});

export type PlaygroundParams = z.infer<typeof playgroundParamsSchema>;

// 快速创建用户的表单校验（规则同后端：用户名 3～50 字符；密码 8～100 字符且同时含大写、小写、数字）

const USERNAME_PATTERN = /^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/;
const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 初始积分在输入框里是文本：空串按 0，其余必须是不小于 0 的整数 */
const creditsField = z
  .union([z.number(), z.string()])
  .transform((value) => {
    if (typeof value === 'number') return Number.isNaN(value) ? undefined : value;
    const trimmed = value.trim();
    if (trimmed === '') return 0;
    const parsed = Number(trimmed);
    return Number.isNaN(parsed) ? undefined : parsed;
  })
  .pipe(
    z
      .number({ required_error: '积分必须是整数', invalid_type_error: '积分必须是整数' })
      .int('积分必须是整数')
      .min(0, '积分不能为负数')
  );

export const quickCreateUserFormSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, '用户名至少 3 个字符')
    .max(50, '用户名最多 50 个字符')
    .regex(USERNAME_PATTERN, '用户名只能包含字母、数字、下划线、横线和中文'),
  password: z
    .string()
    .min(8, '密码至少 8 个字符')
    .max(100, '密码最多 100 个字符')
    .regex(PASSWORD_PATTERN, '密码必须包含大写字母、小写字母和数字'),
  email: z
    .string()
    .trim()
    .max(254, '邮箱格式不正确')
    .refine((value) => value === '' || EMAIL_PATTERN.test(value), '邮箱格式不正确'),
  role: z.enum(['user', 'admin']),
  credits: creditsField,
});

export type QuickCreateUserFormInput = z.input<typeof quickCreateUserFormSchema>;
export type QuickCreateUserFormData = z.output<typeof quickCreateUserFormSchema>;
