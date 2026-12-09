import { z } from 'zod';

export type QuickCreateUserPayload = {
  username: string;
  password: string;
  role: 'admin' | 'user';
  email?: string;
  credits?: number;
};

const USERNAME_PATTERN = /^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/;
const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const creditsField = z
  .union([z.number(), z.string()])
  .transform((val) => {
    if (typeof val === 'number') return Number.isNaN(val) ? undefined : val;
    const trimmed = val.trim();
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
    .refine((val) => val === '' || EMAIL_PATTERN.test(val), '邮箱格式不正确'),
  role: z.enum(['user', 'admin']),
  credits: creditsField,
});

export type QuickCreateUserFormInput = z.input<typeof quickCreateUserFormSchema>;
export type QuickCreateUserFormData = z.output<typeof quickCreateUserFormSchema>;

/** 邮箱去空格后为空时不带 email 字段（后端对空字符串会报 400）；密码原样保留 */
export function buildCreateUserBody(values: {
  username: string;
  password: string;
  email: string;
  role: 'user' | 'admin';
  credits: number;
}): QuickCreateUserPayload {
  const email = values.email.trim();
  const base: QuickCreateUserPayload = {
    username: values.username.trim(),
    password: values.password,
    role: values.role,
    credits: values.credits,
  };
  return email ? { ...base, email } : base;
}
