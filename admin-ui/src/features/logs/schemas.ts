import { isValid, parse } from 'date-fns';
import { z } from 'zod';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const dateStringSchema = z
  .string()
  .regex(DATE_RE)
  .refine((val) => {
    const parsed = parse(val, 'yyyy-MM-dd', new Date());
    if (!isValid(parsed)) return false;
    const [y, m, d] = val.split('-').map(Number);
    return parsed.getFullYear() === y && parsed.getMonth() + 1 === m && parsed.getDate() === d;
  })
  .optional()
  .catch(undefined);

const optionalTrimmedString = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((val) => (val === '' ? undefined : val))
    .optional()
    .catch(undefined);

export const logListParamsSchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .pipe(z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100)]))
    .catch(20),
  q: optionalTrimmedString(64),
  action: optionalTrimmedString(100),
  dateRange: z.enum(['all', 'today', 'yesterday', 'week', 'month', 'custom']).catch('all'),
  startDate: dateStringSchema,
  endDate: dateStringSchema,
});

export type LogListParams = z.infer<typeof logListParamsSchema>;
export type LogDateRange = LogListParams['dateRange'];
