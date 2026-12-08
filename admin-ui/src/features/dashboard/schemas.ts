import { z } from 'zod';
import { RECHARGE_MAX, RECHARGE_MIN } from './constants';

const amountField = z
  .union([z.number(), z.string()])
  .transform((val) => {
    if (typeof val === 'number') return Number.isNaN(val) ? undefined : val;
    const trimmed = val.trim();
    if (trimmed === '') return undefined;
    const parsed = Number(trimmed);
    return Number.isNaN(parsed) ? undefined : parsed;
  })
  .pipe(
    z
      .number({ required_error: '请输入充值金额', invalid_type_error: '请输入充值金额' })
      .int('充值金额必须是整数')
      .min(RECHARGE_MIN, '充值金额至少为 1')
      .max(RECHARGE_MAX, '单次充值不能超过 1,000,000')
  );

export const quickRechargeFormSchema = z.object({
  userId: z
    .number({ required_error: '请选择用户', invalid_type_error: '请选择用户' })
    .nullable()
    .refine((value): value is number => value !== null && Number.isInteger(value) && value > 0, '请选择用户')
    .transform((value) => value),
  amount: amountField,
  reason: z.string().trim().max(500, '备注最多 500 个字符'),
});

export type QuickRechargeFormInput = z.input<typeof quickRechargeFormSchema>;
export type QuickRechargeFormData = z.output<typeof quickRechargeFormSchema>;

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

const USERNAME_PATTERN = /^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/;
const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
