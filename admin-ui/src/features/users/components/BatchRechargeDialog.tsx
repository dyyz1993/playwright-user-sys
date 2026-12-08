import { zodResolver } from '@hookform/resolvers/zod';
import { Coins, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useBatchRechargeUsers } from '../api';
import { RECHARGE_PRESETS } from '../constants';
import { rechargeFormSchema, type RechargeFormInput, type RechargeFormValues } from '../schemas';
import type { BatchRechargeData } from '../types';
import { buildBatchRechargeBody, formatUserNameSummary } from '../utils';

export type BatchRechargeDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  users: { id: number; username: string }[];
  onDone: (result: BatchRechargeData) => void;
};

export function BatchRechargeDialog({ open, onOpenChange, users, onDone }: BatchRechargeDialogProps) {
  const batchMutation = useBatchRechargeUsers();
  const [discardOpen, setDiscardOpen] = useState(false);

  const form = useForm<RechargeFormInput, unknown, RechargeFormValues>({
    resolver: zodResolver(rechargeFormSchema),
    mode: 'onBlur',
    defaultValues: { amount: '', reason: '' },
  });

  useEffect(() => {
    if (open) {
      form.reset({ amount: '', reason: '' });
      setDiscardOpen(false);
    }
  }, [open, form]);

  const values = form.watch();
  const hasInput = String(values.amount).trim() !== '' || values.reason.trim() !== '';

  const requestClose = () => {
    if (batchMutation.isPending) return;
    if (hasInput) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  };

  const onSubmit = async (parsed: RechargeFormValues) => {
    if (users.length === 0 || batchMutation.isPending) return;
    try {
      const result = await batchMutation.mutateAsync(
        buildBatchRechargeBody(
          users.map((u) => u.id),
          parsed
        )
      );
      onOpenChange(false);
      onDone(result);
    } catch (error) {
      toast.error(toApiError(undefined, error).message, { duration: 6000 });
    }
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) requestClose();
        }}
      >
        <DialogContent
          className="sm:max-w-[440px]"
          onEscapeKeyDown={(event) => {
            if (batchMutation.isPending) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (batchMutation.isPending) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>批量充值</DialogTitle>
            <DialogDescription className="space-y-1">
              <span className="block">给 {users.length} 个用户每人充值</span>
              <span className="block text-xs text-muted-foreground">{formatUserNameSummary(users)}</span>
            </DialogDescription>
          </DialogHeader>

          <Form {...form}>
            <form onSubmit={(e) => void form.handleSubmit(onSubmit)(e)} noValidate className="space-y-4">
              <FormField
                control={form.control}
                name="amount"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <FormLabel>
                        充值金额 <span className="text-destructive">*</span>
                      </FormLabel>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {RECHARGE_PRESETS.map((preset) => (
                          <Button
                            key={preset}
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs tabular-nums"
                            data-testid={`batch-recharge-preset-${preset}`}
                            disabled={batchMutation.isPending}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                              form.setValue('amount', String(preset), { shouldDirty: true, shouldValidate: true });
                              form.setFocus('amount');
                            }}
                          >
                            {preset}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <FormControl>
                      <Input
                        {...field}
                        type="text"
                        inputMode="numeric"
                        autoFocus
                        placeholder="请输入充值金额"
                        data-testid="batch-recharge-amount"
                        disabled={batchMutation.isPending}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="reason"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>备注</FormLabel>
                    <FormControl>
                      <Textarea
                        {...field}
                        placeholder="选填"
                        rows={3}
                        data-testid="batch-recharge-reason"
                        disabled={batchMutation.isPending}
                        onKeyDown={(event) => {
                          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                            event.preventDefault();
                            void form.handleSubmit(onSubmit)();
                          }
                        }}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <DialogFooter className="gap-2">
                <Button
                  type="button"
                  variant="outline"
                  data-testid="batch-recharge-cancel"
                  disabled={batchMutation.isPending}
                  onClick={requestClose}
                >
                  取消
                </Button>
                <Button type="submit" data-testid="batch-recharge-submit" disabled={batchMutation.isPending}>
                  {batchMutation.isPending ? (
                    <>
                      <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                      充值中…
                    </>
                  ) : (
                    <>
                      <Coins aria-hidden className="h-4 w-4" />
                      批量充值
                    </>
                  )}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃未保存的修改？"
        description="关闭后已填写的内容不会保存。"
        cancelText="继续编辑"
        confirmText="放弃"
        destructive
        onConfirm={() => {
          setDiscardOpen(false);
          form.reset({ amount: '', reason: '' });
          onOpenChange(false);
        }}
        testId="discard-dialog"
      />
    </>
  );
}
