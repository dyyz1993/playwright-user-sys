import { z } from 'zod';
import {
  BATCH_CREATE_MAX,
  BATCH_CREATE_MIN,
  BATCH_PREFIX_MAX,
  BATCH_PREFIX_MIN,
  PASSWORD_PATTERN,
  RECHARGE_MAX,
  RECHARGE_MIN,
} from './constants';

function intInputField(opts: {
  empty: string;
  int: string;
  min?: readonly [number, string];
  max?: readonly [number, string];
}) {
  return z
    .union([z.string(), z.number()])
    .superRefine((val, ctx) => {
      const str = typeof val === 'number' ? String(val) : val.trim();
      if (str === '') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: opts.empty });
        return;
      }
      const num = Number(str);
      if (!Number.isFinite(num) || !Number.isInteger(num)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: opts.int });
        return;
      }
      if (opts.min && num < opts.min[0]) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: opts.min[1] });
        return;
      }
      if (opts.max && num > opts.max[0]) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: opts.max[1] });
      }
    })
    .transform((val) => Number(typeof val === 'number' ? val : val.trim()));
}

export const userListParamsSchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .pipe(z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100)]))
    .catch(20),
  q: z.string().trim().max(200).optional().catch(undefined),
  role: z.enum(['admin', 'user']).optional().catch(undefined),
  status: z.enum(['active', 'inactive']).optional().catch(undefined),
  sort: z.enum(['username', 'email', 'credits', 'created_at']).catch('created_at'),
  order: z.enum(['asc', 'desc']).catch('desc'),
});
export type UserListParams = z.infer<typeof userListParamsSchema>;

export const userDrawerIdSchema = z.coerce.number().int().positive();

const sharedPasswordRule = z
  .string()
  .min(8, '密码至少 8 个字符')
  .max(100, '密码最多 100 个字符')
  .regex(PASSWORD_PATTERN, '密码必须包含大写字母、小写字母和数字');

export const userEditFormSchema = z.object({
  email: z.union([z.literal(''), z.string().trim().max(254, '邮箱最多 254 个字符').email('邮箱格式不正确')]),
  role: z.enum(['admin', 'user']),
  // suspended 仅用于保持已有状态，不会传给后端
  status: z.enum(['active', 'inactive', 'suspended']),
  webhook_url: z.union([
    z.literal(''),
    z
      .string()
      .trim()
      .max(255, 'Webhook URL 最长 255 个字符')
      .url('Webhook URL 必须是合法的网址')
      .refine((v) => /^https?:\/\//i.test(v), 'Webhook URL 必须是 http(s) 地址'),
  ]),
  password: z.union([z.literal(''), sharedPasswordRule]),
  // 是否允许使用云端浏览器（云端浏览器池化调度）；开关关闭时该账号的会话永远不落云端网关
  allowCloud: z.boolean(),
});
export type UserEditFormValues = z.infer<typeof userEditFormSchema>;

export const rechargeFormSchema = z.object({
  amount: intInputField({
    empty: '请输入充值金额',
    int: '充值金额必须是整数',
    min: [RECHARGE_MIN, `充值金额至少为 ${RECHARGE_MIN}`],
    max: [RECHARGE_MAX, '单次充值不能超过 1,000,000'],
  }),
  reason: z.string().trim().max(500, '备注最多 500 个字符'),
});
export type RechargeFormInput = z.input<typeof rechargeFormSchema>;
export type RechargeFormValues = z.output<typeof rechargeFormSchema>;

export const batchCreateUsersFormSchema = z
  .object({
    count: intInputField({
      empty: '请输入数量',
      int: '数量必须是整数',
      min: [BATCH_CREATE_MIN, `数量不能少于 ${BATCH_CREATE_MIN}`],
      max: [BATCH_CREATE_MAX, `一次最多创建 ${BATCH_CREATE_MAX} 个`],
    }),
    prefix: z
      .string()
      .trim()
      .min(1, '请输入用户名前缀')
      .min(BATCH_PREFIX_MIN, `用户名前缀至少 ${BATCH_PREFIX_MIN} 个字符`)
      .max(BATCH_PREFIX_MAX, `用户名前缀最多 ${BATCH_PREFIX_MAX} 个字符`)
      .regex(/^[A-Za-z0-9_-]+$/, '用户名前缀只能包含字母、数字、下划线和横线'),
    role: z.enum(['admin', 'user']),
    credits: intInputField({
      empty: '请输入初始积分',
      int: '积分必须是整数',
      min: [0, '积分不能为负数'],
    }),
    passwordMode: z.enum(['random', 'shared']),
    password: z.string(),
  })
  .superRefine((values, ctx) => {
    if (values.passwordMode === 'shared') {
      const checked = sharedPasswordRule.safeParse(values.password);
      if (!checked.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['password'],
          message: checked.error.issues[0]?.message ?? '密码格式不正确',
        });
      }
    }
  });
export type BatchCreateUsersFormInput = z.input<typeof batchCreateUsersFormSchema>;
export type BatchCreateUsersFormValues = z.output<typeof batchCreateUsersFormSchema>;
