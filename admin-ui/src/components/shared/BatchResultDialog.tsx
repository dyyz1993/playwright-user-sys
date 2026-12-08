import { useEffect } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ignoreToastOutside } from '@/components/ui/toast-outside';
import { CopyButton } from './CopyButton';

export type BatchFailure = {
  id: string | number;
  label: string;
  error: string;
};

export type BatchResultDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  succeededCount: number;
  failedCount: number;
  failures: BatchFailure[];
  testId?: string;
};

export function BatchResultDialog({
  open,
  onOpenChange,
  title,
  succeededCount,
  failedCount,
  failures,
  testId = 'batch-result-dialog',
}: BatchResultDialogProps) {
  useEffect(() => {
    if (!open) return;
    if (failedCount === 0) {
      toast.success(`${title}：成功 ${succeededCount} 个`);
      const timer = window.setTimeout(() => onOpenChange(false), 5000);
      return () => window.clearTimeout(timer);
    }
    toast.error(`成功 ${succeededCount} 个，失败 ${failedCount} 个`, {
      duration: 6000,
      action: {
        label: '查看详情',
        onClick: () => onOpenChange(true),
      },
    });
  }, [open, failedCount, succeededCount, title, onOpenChange]);

  const failureText = failures.map((item) => `${item.label} (${item.id}): ${item.error}`).join('\n');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid={testId} onPointerDownOutside={ignoreToastOutside} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            成功 {succeededCount} 个，失败 {failedCount} 个
          </DialogDescription>
        </DialogHeader>
        {failures.length > 0 ? (
          <div className="max-h-60 space-y-2 overflow-y-auto rounded-md border bg-muted/40 p-3 text-xs">
            {failures.map((item) => (
              <div
                key={String(item.id)}
                className="flex items-start justify-between gap-2 border-b pb-2 last:border-b-0 last:pb-0"
              >
                <span className="font-medium text-foreground">{item.label}</span>
                <span className="text-right text-destructive-text">{item.error}</span>
              </div>
            ))}
          </div>
        ) : null}
        <DialogFooter className="gap-2 sm:justify-between">
          {failures.length > 0 ? <CopyButton value={failureText} label="复制失败明细" /> : <span />}
          <Button type="button" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
