import { zodResolver } from '@hookform/resolvers/zod';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Form, FormControl, FormField, FormItem, FormLabel } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { useCleanupExpiredStorageMutation } from '../api';
import { CLEANUP_DAYS_DEFAULT } from '../constants';
import { cleanupExpiredSchema, type CleanupExpiredFormInput, type CleanupExpiredFormValues } from '../schemas';
import { formatCleanupExpiredToast } from '../utils';

export type StorageCleanupExpiredDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * 清理过期数据：天数输入框、动态说明和「此操作不可撤销」放在共享 ConfirmDialog 的 children 里。
 * 天数不合法时用 confirmDisabled 只禁用「开始清理」（取消、Esc 照常可用）；
 * 在输入框里回车和点按钮是同一条提交路径。
 */
export function StorageCleanupExpiredDialog({ open, onOpenChange }: StorageCleanupExpiredDialogProps) {
  const cleanupExpired = useCleanupExpiredStorageMutation();

  const form = useForm<CleanupExpiredFormInput, unknown, CleanupExpiredFormValues>({
    resolver: zodResolver(cleanupExpiredSchema),
    mode: 'onChange',
    defaultValues: { days: String(CLEANUP_DAYS_DEFAULT) },
  });

  useEffect(() => {
    if (open) {
      form.reset({ days: String(CLEANUP_DAYS_DEFAULT) });
    }
  }, [open, form]);

  const rawDays = form.watch('days');
  const parsed = cleanupExpiredSchema.safeParse({ days: rawDays });
  const errorMessage = !parsed.success ? parsed.error.issues[0]?.message : undefined;

  const submitForm = form.handleSubmit(async (values) => {
    if (cleanupExpired.isPending) return;
    try {
      const result = await cleanupExpired.mutateAsync({ days: values.days });
      onOpenChange(false);
      const feedback = formatCleanupExpiredToast(values.days, result);
      if (feedback.tone === 'success') {
        toast.success(feedback.message);
      } else {
        toast.info(feedback.message);
      }
    } catch (error) {
      onOpenChange(false);
      const message = toApiError(undefined, error).message;
      toast.error(`清理失败：${message}`, { duration: 6000 });
    }
  });

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="清理过期数据"
      description="将删除所有用户中超过指定天数没有使用过的共享数据目录。"
      destructive
      loading={cleanupExpired.isPending}
      confirmDisabled={!parsed.success}
      confirmText={cleanupExpired.isPending ? '清理中…' : '开始清理'}
      onConfirm={() => void submitForm()}
      testId="storage-cleanup-expired-dialog"
    >
      <Form {...form}>
        <form onSubmit={(event) => void submitForm(event)} className="space-y-4" noValidate>
          <FormField
            control={form.control}
            name="days"
            render={({ field }) => (
              <FormItem>
                <FormLabel>天数</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    value={String(field.value ?? '')}
                    type="text"
                    inputMode="numeric"
                    aria-invalid={!parsed.success || undefined}
                    disabled={cleanupExpired.isPending}
                    data-testid="storage-cleanup-expired-input"
                    className="w-32 tabular-nums"
                    onFocus={(event) => event.currentTarget.select()}
                  />
                </FormControl>
                {errorMessage ? (
                  <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive-text">
                    <CircleAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
                    <span>{errorMessage}</span>
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    将删除超过 {parsed.success ? parsed.data.days : CLEANUP_DAYS_DEFAULT} 天没有使用过的共享数据
                  </p>
                )}
              </FormItem>
            )}
          />

          <div className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-foreground">
            <TriangleAlert aria-hidden className="h-4 w-4 shrink-0 text-warning-text" />
            <span>此操作不可撤销。</span>
          </div>
        </form>
      </Form>
    </ConfirmDialog>
  );
}
