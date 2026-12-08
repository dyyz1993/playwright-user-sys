import { format, isValid, parse } from 'date-fns';
import { z } from 'zod';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 严格校验 YYYY-MM-DD 是否为真实存在的日历日期（拒绝 2026-13-40、2026-02-30） */
export function isValidDateString(value: string | undefined): value is string {
  if (!value || !DATE_RE.test(value)) return false;
  const parsed = parse(value, 'yyyy-MM-dd', new Date());
  return isValid(parsed) && format(parsed, 'yyyy-MM-dd') === value;
}

const dateStringSchema = z
  .string()
  .refine((value) => isValidDateString(value))
  .optional()
  .catch(undefined);

export const creditListParamsSchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .pipe(z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100)]))
    .catch(20),
  userId: z.coerce.number().int().positive().optional().catch(undefined),
  action: z.enum(['recharge', 'use', 'refund']).optional().catch(undefined),
  dateRange: z.enum(['all', 'today', 'yesterday', 'week', 'month', 'custom']).catch('all'),
  startDate: dateStringSchema,
  endDate: dateStringSchema,
  sort: z.literal('created_at').catch('created_at'),
  order: z.enum(['asc', 'desc']).catch('desc'),
});

export type CreditListParams = z.infer<typeof creditListParamsSchema>;
