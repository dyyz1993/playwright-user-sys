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
