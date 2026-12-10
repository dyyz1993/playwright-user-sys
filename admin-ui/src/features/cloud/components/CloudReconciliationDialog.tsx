import { zodResolver } from '@hookform/resolvers/zod';
import { LoaderCircle } from 'lucide-react';
import { useForm } from 'react-hook-form';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useUpsertCloudReconciliation } from '../api';
import type { CloudPricingItem } from '../types';
import { buildReconciliationBody } from '../utils';
import { reconciliationFormSchema, type ReconciliationFormInput } from '../schemas';

export type CloudReconciliationDialogProps = {
  pricing: CloudPricingItem[];
  /** 预选的厂商 kind（从对账表某一行的「再录一条」来） */
  initialKind?: string;
  onClose: () => void;
};

/** ⑧ 录入对账：同一期同一家重复提交 = 更新；我们这边的数由服务端按流水算，前端不另算一套 */
export function CloudReconciliationDialog({ pricing, initialKind, onClose }: CloudReconciliationDialogProps) {
  const upsertMutation = useUpsertCloudReconciliation();
  const form = useForm<ReconciliationFormInput>({
    resolver: zodResolver(reconciliationFormSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: { period: '', providerKind: initialKind ?? '', reportedSeconds: '', reportedCost: '', note: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      // schema 只校验不换算；字符串 → 数字 / null 的换算集中在 buildReconciliationBody
      await upsertMutation.mutateAsync(buildReconciliationBody(values));
      toast.success('对账记录已保存');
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
      <DialogContent className="sm:max-w-md" data-testid="cloud-reconciliation-dialog">
        <DialogHeader>
          <DialogTitle>录入对账</DialogTitle>
          <DialogDescription>同一对账期同一厂商再次提交会更新已有记录</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="space-y-3" onSubmit={(event) => void onSubmit(event)} noValidate>
            <FormField
              control={form.control}
              name="period"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>对账期</FormLabel>
                  <FormControl>
                    <Input placeholder="2026-12 或 2026-12-31" aria-label="对账期" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="providerKind"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>厂商</FormLabel>
                  <Select value={field.value || undefined} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger aria-label="厂商">
                        <SelectValue placeholder="选择厂商" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {pricing.length === 0 ? (
                        <SelectItem value="__none__" disabled>
                          还没有价目，先到价目表配置
                        </SelectItem>
                      ) : (
                        pricing.map((item) => (
                          <SelectItem key={item.providerKind} value={item.providerKind}>
                            {item.displayName || item.providerKind}
                          </SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="reportedSeconds"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>厂商认的秒数</FormLabel>
                  <FormControl>
                    <Input placeholder="从厂商后台抄，留空 = 没有抄到" aria-label="厂商认的秒数" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="reportedCost"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>厂商认的费用</FormLabel>
                  <FormControl>
                    <Input placeholder="如 0.42，留空 = 没有抄到" aria-label="厂商认的费用" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="note"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>备注</FormLabel>
                  <FormControl>
                    <Textarea rows={2} aria-label="备注" {...field} value={`${field.value ?? ''}`} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                取消
              </Button>
              <Button type="submit" disabled={upsertMutation.isPending} data-testid="cloud-reconciliation-save">
                {upsertMutation.isPending ? <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" /> : null}
                保存
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
