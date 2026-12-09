import { Coins, LoaderCircle } from 'lucide-react';
import type { RefObject } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { UserSelect, type UserOption } from '@/components/shared/UserSelect';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { formatNumber } from '@/lib/format';
import { RECHARGE_PRESETS } from '../constants';
import type { QuickRechargeFormData, QuickRechargeFormInput } from '../schemas';

export type QuickRechargeFormProps = {
  form: UseFormReturn<QuickRechargeFormInput, unknown, QuickRechargeFormData>;
  selectedUserId: number | null;
  /** 选中用户的余额（从 onSearch / onLookup 的返回里按 id 记下，A2.11 第 6 条） */
  selectedUserCredits: number | null;
  submitting: boolean;
  inputsDisabled: boolean;
  submitDisabled: boolean;
  amountInputRef: RefObject<HTMLInputElement | null>;
  userSelectAnchorRef: RefObject<HTMLDivElement | null>;
  /** 搜用户（本域 api.ts 的 searchUsers，结果记进缓存给「当前余额」用） */
  onSearch: (keyword: string, signal: AbortSignal) => Promise<UserOption[]>;
  /** 按 id 回显（本域 api.ts 的 lookupUser） */
  onLookup: (id: number, signal: AbortSignal) => Promise<UserOption | null>;
  onUserChange: (id: number | null) => void;
  onPresetClick: (preset: number) => void;
  onCancel: () => void;
  onSubmit: (values: QuickRechargeFormData) => Promise<void>;
};

export function QuickRechargeForm({
  form,
  selectedUserId,
  selectedUserCredits,
  submitting,
  inputsDisabled,
  submitDisabled,
  amountInputRef,
  userSelectAnchorRef,
  onSearch,
  onLookup,
  onUserChange,
  onPresetClick,
  onCancel,
  onSubmit,
}: QuickRechargeFormProps) {
  return (
    <Form {...form}>
      <form onSubmit={(event) => void form.handleSubmit(onSubmit)(event)} noValidate className="space-y-4">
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
              <FormControl>
                {/* 共享 UserSelect（A2.11）：打开对话框后聚焦它的触发按钮（combobox） */}
                <div ref={userSelectAnchorRef}>
                  <UserSelect
                    value={selectedUserId}
                    onChange={onUserChange}
                    onSearch={onSearch}
                    onLookup={onLookup}
                    disabled={submitting}
                    testId="quick-recharge-user"
                    placeholder="输入用户名或邮箱搜索"
                  />
                </div>
              </FormControl>
              {selectedUserId !== null && selectedUserCredits !== null ? (
                <p data-testid="quick-recharge-selected" className="text-xs text-muted-foreground">
                  {`当前余额 ${formatNumber(selectedUserCredits)} 积分`}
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
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => onPresetClick(preset)}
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
                        void form.handleSubmit(onSubmit)();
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
            onClick={onCancel}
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
  );
}
