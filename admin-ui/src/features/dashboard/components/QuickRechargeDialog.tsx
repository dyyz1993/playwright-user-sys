import { zodResolver } from '@hookform/resolvers/zod';
import { X } from 'lucide-react';
import { type RefObject, useCallback, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ignoreToastOutside } from '@/components/ui/toast-outside';
import { formatNumber } from '@/lib/format';
import { lookupUser, searchUsers } from '../api';
import { quickRechargeFormSchema, type QuickRechargeFormData, type QuickRechargeFormInput } from '../schemas';
import type { QuickRechargePayload, QuickRechargeResponseData, RechargeUserOption } from '../types';
import { buildRechargeBody } from '../utils';
import { DiscardChangesDialog } from './DiscardChangesDialog';
import { QuickRechargeForm } from './QuickRechargeForm';

export type QuickRechargeDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (params: { userId: number; body: QuickRechargePayload }) => Promise<QuickRechargeResponseData>;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
};

const EMPTY_VALUES: QuickRechargeFormInput = {
  userId: null,
  amount: '',
  reason: '',
};

export function QuickRechargeDialog({ open, onOpenChange, onSubmit, returnFocusRef }: QuickRechargeDialogProps) {
  const [selectedUser, setSelectedUser] = useState<RechargeUserOption | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);

  const amountInputRef = useRef<HTMLInputElement | null>(null);
  /** 共享 UserSelect 外层容器：打开对话框后把焦点交给它的触发按钮（combobox，A2.11 第 1 条） */
  const userSelectAnchorRef = useRef<HTMLDivElement | null>(null);
  /** 查过的用户按 id 记下：「当前余额」要从这里取（共享 UserSelect 的缓存不对外暴露，A2.11 组件拆解） */
  const userCacheRef = useRef(new Map<number, RechargeUserOption>());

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

  /** onSearch 包装：返回给下拉之前把结果按 id 记进缓存 */
  const handleSearch = useCallback(async (keyword: string, signal: AbortSignal) => {
    const items = await searchUsers(keyword, signal);
    for (const item of items) userCacheRef.current.set(item.id, item);
    return items;
  }, []);

  /** onLookup 包装：同样记缓存（回显已选用户的场景，A2.11 数据来源表） */
  const handleLookup = useCallback(async (id: number, signal: AbortSignal) => {
    const found = await lookupUser(id, signal);
    if (found) userCacheRef.current.set(found.id, found);
    return found;
  }, []);

  const handleUserChange = (id: number | null) => {
    if (id === null) {
      setSelectedUser(null);
      form.reset(EMPTY_VALUES);
      return;
    }
    const user = userCacheRef.current.get(id) ?? null;
    setSelectedUser(user);
    form.setValue('userId', id, { shouldValidate: true });
    // 选中后焦点落到金额框（A2.11 第 6 条）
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
            userSelectAnchorRef.current?.querySelector('button')?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (returnFocusRef?.current) {
              event.preventDefault();
              returnFocusRef.current.focus();
            }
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
          <QuickRechargeForm
            form={form}
            selectedUserId={selectedUser?.id ?? null}
            selectedUserCredits={selectedUser?.credits ?? null}
            submitting={submitting}
            inputsDisabled={inputsDisabled}
            submitDisabled={submitDisabled}
            amountInputRef={amountInputRef}
            userSelectAnchorRef={userSelectAnchorRef}
            onSearch={handleSearch}
            onLookup={handleLookup}
            onUserChange={handleUserChange}
            onPresetClick={handlePresetClick}
            onCancel={requestClose}
            onSubmit={handleFormSubmit}
          />
        </DialogContent>
      </Dialog>

      <DiscardChangesDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        onConfirm={() => {
          resetAll();
          onOpenChange(false);
        }}
      />
    </>
  );
}
