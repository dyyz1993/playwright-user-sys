import { isValid, parse } from 'date-fns';
import { z } from 'zod';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 严格校验 YYYY-MM-DD 是否为真实日历日期（拒绝 2026-13-01、2026-02-30） */
function isValidCalendarDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = parse(value, 'yyyy-MM-dd', new Date(2000, 0, 1));
  if (!isValid(parsed)) return false;
  const [y, m, d] = value.split('-').map(Number);
  return parsed.getFullYear() === y && parsed.getMonth() + 1 === m && parsed.getDate() === d;
}

const optionalNonEmptyTrimmed = (maxLen: number) => z.string().trim().min(1).max(maxLen).optional().catch(undefined);

const optionalDateString = z.string().refine(isValidCalendarDate).optional().catch(undefined);

/** 会话列表 URL 参数（抽屉参数 `session` 不在此 schema 内，避免被 setParams / reset 影响） */
export const sessionListParamsSchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .pipe(z.union([z.literal(20), z.literal(50), z.literal(100)]))
    .catch(20),
  userId: z
    .string()
    .regex(/^\d{1,10}$/)
    .optional()
    .catch(undefined),
  status: z.enum(['active', 'ended', 'error']).optional().catch(undefined),
  q: optionalNonEmptyTrimmed(64),
  machine: optionalNonEmptyTrimmed(128),
  dateRange: z.enum(['all', 'today', 'yesterday', 'week', 'month', 'custom']).catch('all'),
  startDate: optionalDateString,
  endDate: optionalDateString,
  sort: z.enum(['created_at', 'duration', 'credits_used', 'updated_at']).catch('created_at'),
  order: z.enum(['asc', 'desc']).catch('desc'),
});

export type SessionListParams = z.infer<typeof sessionListParamsSchema>;
