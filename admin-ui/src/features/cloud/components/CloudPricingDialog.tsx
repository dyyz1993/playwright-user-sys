import { zodResolver } from '@hookform/resolvers/zod';
import { LoaderCircle } from 'lucide-react';
import { useForm, type UseFormReturn } from 'react-hook-form';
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
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useUpdateCloudPricing } from '../api';
import type { CloudPricingItem } from '../types';
import { buildPricingPatch } from '../utils';
import { pricingFormSchema, type PricingFormInput } from '../schemas';

export type CloudPricingDialogProps = {
  pricing: CloudPricingItem | null;
  onClose: () => void;
};

function toFormValues(item: CloudPricingItem): PricingFormInput {
  return {
    displayName: item.displayName,
    currency: item.currency,
    pricePerHour: `${item.pricePerHour}`,
    billingIncrementSeconds: `${item.billingIncrementSeconds}`,
    freeDailySeconds: item.freeDailySeconds === null ? '' : `${item.freeDailySeconds}`,
    freeMonthlySeconds: item.freeMonthlySeconds === null ? '' : `${item.freeMonthlySeconds}`,
    quotaResetHourUtc: `${item.quotaResetHourUtc}`,
    dailyBudgetSeconds: item.dailyBudgetSeconds === null ? '' : `${item.dailyBudgetSeconds}`,
    sourceUrl: item.sourceUrl ?? '',
    notes: item.notes ?? '',
  };
}

type PricingForm = UseFormReturn<PricingFormInput>;

function PricingField({
  form,
  name,
  label,
  placeholder,
  hint,
}: {
  form: PricingForm;
  name: keyof PricingFormInput;
  label: string;
  placeholder?: string;
  hint?: string;
}) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem className="min-w-0">
          <FormLabel>{label}</FormLabel>
          <FormControl>
            {name === 'notes' ? (
              <Textarea
                rows={2}
                placeholder={placeholder}
                aria-label={label}
                {...field}
                value={`${field.value ?? ''}`}
              />
            ) : (
              <Input placeholder={placeholder} aria-label={label} {...field} value={`${field.value ?? ''}`} />
            )}
          </FormControl>
          {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** ⑦ 编辑价目对话框：只提交改动过的字段；清空的额度 / 链接 / 备注提交 null（= 没有 / 不限） */
export function CloudPricingDialog({ pricing, onClose }: CloudPricingDialogProps) {
  const updateMutation = useUpdateCloudPricing();
  const form = useForm<PricingFormInput>({
    resolver: zodResolver(pricingFormSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: pricing ? toFormValues(pricing) : undefined,
  });

  if (!pricing) return null;

  const onSubmit = form.handleSubmit(async (values) => {
    // schema 只校验不换算；字符串 → 秒 / null 的换算集中在 buildPricingPatch
    const body = buildPricingPatch(pricing, values);
    if (Object.keys(body).length === 0) {
      toast.info('没有改动，无需保存');
      onClose();
      return;
    }
    try {
      await updateMutation.mutateAsync({ kind: pricing.providerKind, body });
      toast.success('价目已更新');
      onClose();
    } catch (err) {
      toast.error(`保存失败：${err instanceof Error ? err.message : '未知错误'}`, { duration: 6000 });
    }
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg" data-testid="cloud-pricing-dialog">
        <DialogHeader>
          <DialogTitle>编辑价目：{pricing.displayName || pricing.providerKind}</DialogTitle>
          <DialogDescription>只影响之后的新会话；已有流水的单价快照不会变</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="space-y-3" onSubmit={(event) => void onSubmit(event)} noValidate>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <PricingField form={form} name="displayName" label="显示名" />
              <PricingField form={form} name="currency" label="币种" placeholder="USD" />
              <PricingField form={form} name="pricePerHour" label="单价 / 小时" placeholder="0.09" />
              <PricingField form={form} name="billingIncrementSeconds" label="计费粒度（秒）" placeholder="1" />
              <PricingField form={form} name="freeDailySeconds" label="每日免费秒数" placeholder="留空 = 没有" />
              <PricingField form={form} name="freeMonthlySeconds" label="每月免费秒数" placeholder="留空 = 没有" />
              <PricingField form={form} name="quotaResetHourUtc" label="每日重置时刻（UTC 小时）" placeholder="0–23" />
              <PricingField form={form} name="dailyBudgetSeconds" label="每日预算秒数" placeholder="留空 = 不限" />
            </div>
            <PricingField form={form} name="sourceUrl" label="出处链接" placeholder="https://…" />
            <PricingField form={form} name="notes" label="备注" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                取消
              </Button>
              <Button type="submit" disabled={updateMutation.isPending} data-testid="cloud-pricing-save">
                {updateMutation.isPending ? <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" /> : null}
                保存
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
