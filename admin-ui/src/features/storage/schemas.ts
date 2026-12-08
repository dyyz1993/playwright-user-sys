import { z } from 'zod';
import { CLEANUP_DAYS_MAX, CLEANUP_DAYS_MIN, STORAGE_SORTABLE_COLUMNS } from './constants';

export const storageListParamsSchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .pipe(z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100)]))
    .catch(20),
  q: z.string().trim().max(200).optional().catch(undefined),
  sort: z.enum(STORAGE_SORTABLE_COLUMNS).catch('totalSize'),
  order: z.enum(['asc', 'desc']).catch('desc'),
});

export type StorageListParams = z.infer<typeof storageListParamsSchema>;

const DAYS_MESSAGE = `天数必须是 ${CLEANUP_DAYS_MIN} 到 ${CLEANUP_DAYS_MAX} 之间的整数`;

export const cleanupExpiredSchema = z.object({
  days: z
    .union([z.string(), z.number()])
    .superRefine((val, ctx) => {
      const str = typeof val === 'number' ? String(val) : val.trim();
      if (str === '') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: DAYS_MESSAGE });
        return;
      }
      const num = Number(str);
      if (!Number.isFinite(num) || !Number.isInteger(num) || num < CLEANUP_DAYS_MIN || num > CLEANUP_DAYS_MAX) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: DAYS_MESSAGE });
      }
    })
    .transform((val) => Number(typeof val === 'number' ? val : val.trim())),
});

export type CleanupExpiredFormInput = z.input<typeof cleanupExpiredSchema>;
export type CleanupExpiredFormValues = z.output<typeof cleanupExpiredSchema>;
