import { zodResolver } from '@hookform/resolvers/zod';
import { Coins, LoaderCircle, X } from 'lucide-react';
import { useRef, useState } from 'react';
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
import { ignoreToastOutside } from '@/components/ui/toast-outside';
import { formatNumber } from '@/lib/format';
import { searchUsers } from '../api';
import { RECHARGE_PRESETS } from '../constants';
import { quickRechargeFormSchema, type QuickRechargeFormData, type QuickRechargeFormInput } from '../schemas';
import type { QuickRechargePayload, QuickRechargeResponseData, RechargeUserOption } from '../types';
import { buildRechargeBody } from '../utils';
import { RechargeUserSelect } from './RechargeUserSelect';

export type QuickRechargeDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (params: { userId: number; body: QuickRechargePayload }) => Promise<QuickRechargeResponseData>;
};

const EMPTY_VALUES: QuickRechargeFormInput = {
  userId: null,
  amount: '',
  reason: '',
};

export function QuickRechargeDialog({ open, onOpenChange, onSubmit }: QuickRechargeDialogProps) {
  const [selectedUser, setSelectedUser] = useState<RechargeUserOption | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);

  const userInputRef = useRef<HTMLInputElement | null>(null);
  const amountInputRef = useRef<HTMLInputElement | null>(null);

  const form = useForm<QuickRechargeFormInput, unknown, QuickRechargeFormData>({
    resolver: zodResolver(quickRechargeFormSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: EMPTY_VALUES,
  });

  const watchedAmount = form.watch('amount');
  const watchedReason = form.watch('reason');
  const hasAmountOrReason = String(watchedAmount ?? '').trim() !== '' || String(watchedReason ?? '').trim() !== '';

  const resetAll = () => {
    setSelectedUser(null);
    setDiscardOpen(false);
    form.reset(EMPTY_VALUES);
  };

  const requestClose = () => {
    if (submitting) return;
    if (hasAmountOrReason) {
      setDiscardOpen(true);
      return;
    }
    resetAll();
    onOpenChange(false);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      requestClose();
      return;
    }
    onOpenChange(true);
  };

  const handleSelectUser = (user: RechargeUserOption | null) => {
    if (!user) {
      setSelectedUser(null);
      form.reset(EMPTY_VALUES);
      window.setTimeout(() => userInputRef.current?.focus(), 0);
      return;
    }
    setSelectedUser(user);
    form.setValue('userId', user.id, { shouldValidate: true });
    window.setTimeout(() => amountInputRef.current?.focus(), 0);
  };

  const handlePresetClick = (preset: number) => {
    form.setValue('amount', String(preset), { shouldDirty: true, shouldValidate: true });
    amountInputRef.current?.focus();
  };

  const handleFormSubmit = async (values: QuickRechargeFormData) => {
    setSubmitting(true);
    try {
      const body = buildRechargeBody({ amount: values.amount, reason: values.reason });
      const data = await onSubmit({ userId: values.userId, body });
      resetAll();
      onOpenChange(false);
      toast.success(
        `已为「${data.username}」充值 ${formatNumber(values.amount)} 积分，当前余额 ${formatNumber(data.credits)}`
      );
    } catch (err) {
      toast.error(toApiError(undefined, err).message);
    } finally {
      setSubmitting(false);
    }
  };

  const inputsDisabled = submitting || !selectedUser;
  const submitDisabled = submitting || !selectedUser || String(watchedAmount ?? '').trim() === '';

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          data-testid="quick-recharge-dialog"
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            userInputRef.current?.focus();
          }}
          onPointerDownOutside={(event) => {
            ignoreToastOutside(event);
            if (submitting) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (submitting) event.preventDefault();
          }}
          className="max-sm:inset-0 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:overflow-y-auto max-sm:rounded-none sm:max-w-[480px]"
        >
          <button
            type="button"
            aria-label="关闭"
            disabled={submitting}
            onClick={requestClose}
            className="absolute top-6 right-6 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 max-sm:right-4"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
          <Form {...form}>
            <form
              onSubmit={(event) => void form.handleSubmit(handleFormSubmit)(event)}
              noValidate
              className="space-y-4"
            >
              <DialogHeader>
                <DialogTitle>充值</DialogTitle>
                <DialogDescription className="sr-only">搜索并选择用户，输入充值金额与可选备注</DialogDescription>
              </DialogHeader>

              <FormField
                control={form.control}
                name="userId"
                render={() => (
                  <FormItem>
                    <FormLabel>
                      用户 <span className="text-destructive">*</span>
                    </FormLabel>
                    <RechargeUserSelect
                      value={selectedUser}
                      onSelect={handleSelectUser}
                      onSearch={searchUsers}
                      disabled={submitting}
                      testId="quick-recharge-user"
                      inputRef={userInputRef}
                    />
                    {selectedUser ? (
                      <p data-testid="quick-recharge-selected" className="text-xs text-muted-foreground">
                        {`当前余额 ${formatNumber(selectedUser.credits)} 积分`}
                      </p>
                    ) : null}
                    <FormMessage />
                  </FormItem>
                )}
              />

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
                            size="xs"
                            data-testid={`quick-recharge-preset-${preset}`}
                            disabled={inputsDisabled}
                            onClick={() => handlePresetClick(preset)}
                          >
                            {preset}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <FormControl>
                      <Input
                        {...field}
                        ref={(node) => {
                          field.ref(node);
                          amountInputRef.current = node;
                        }}
                        inputMode="numeric"
                        data-testid="quick-recharge-amount"
                        placeholder="请输入充值金额"
                        disabled={inputsDisabled}
                        autoComplete="off"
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
                        data-testid="quick-recharge-reason"
                        placeholder="选填"
                        disabled={inputsDisabled}
                        rows={3}
                        onKeyDown={(event) => {
                          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                            event.preventDefault();
                            if (!submitDisabled) {
                              void form.handleSubmit(handleFormSubmit)();
                            }
                          }
                        }}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <DialogFooter className="pt-2">
                <Button
                  type="button"
                  variant="outline"
                  data-testid="quick-recharge-cancel"
                  disabled={submitting}
                  onClick={requestClose}
                >
                  取消
                </Button>
                <Button type="submit" data-testid="quick-recharge-submit" disabled={submitDisabled}>
                  {submitting ? (
                    <>
                      <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                      充值中…
                    </>
                  ) : (
                    <>
                      <Coins aria-hidden className="h-4 w-4" />
                      充值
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
          resetAll();
          onOpenChange(false);
        }}
        testId="discard-dialog"
      />
    </>
  );
}
