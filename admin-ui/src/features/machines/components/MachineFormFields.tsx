import type { Control } from 'react-hook-form';
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { machineBackendView } from '@/lib/status-labels';
import type { MachineFormInput, MachineFormValues } from '../schemas';

export type MachineFormFieldsProps = {
  control: Control<MachineFormInput, unknown, MachineFormValues>;
  isEdit: boolean;
  isSubmitting: boolean;
};

const SCHEDULING_TIER_OPTIONS = [
  { value: 'primary', label: '主力（有容量就一直用）' },
  { value: 'overflow', label: '扩容（主力没有空位时介入）' },
  { value: 'fallback', label: '兜底（主力扩容都不行才用）' },
] as const;

export function MachineFormFields({ control, isEdit, isSubmitting }: MachineFormFieldsProps) {
  const portPlaceholder = isEdit ? '留空表示不修改' : '留空表示不设置';

  return (
    <>
      <FormField
        control={control}
        name="hostname"
        render={({ field }) => (
          <FormItem>
            <FormLabel>主机名 *</FormLabel>
            <FormControl>
              <Input
                {...field}
                autoFocus
                placeholder="请输入主机名"
                disabled={isSubmitting}
                data-testid="machine-form-hostname"
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={control}
        name="ip"
        render={({ field }) => (
          <FormItem>
            <FormLabel>IP 地址 *</FormLabel>
            <FormControl>
              <Input
                {...field}
                placeholder="例如 192.0.2.10"
                disabled={isSubmitting}
                className="font-mono"
                data-testid="machine-form-ip"
              />
            </FormControl>
            <FormDescription>有效的 IPv4 地址</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField
          control={control}
          name="grpcPort"
          render={({ field }) => (
            <FormItem>
              <FormLabel>gRPC 端口</FormLabel>
              <FormControl>
                <Input
                  type="number"
                  inputMode="numeric"
                  placeholder={portPlaceholder}
                  disabled={isSubmitting}
                  name={field.name}
                  ref={field.ref}
                  onBlur={field.onBlur}
                  value={typeof field.value === 'number' && !Number.isNaN(field.value) ? field.value : ''}
                  onChange={(event) => {
                    const raw = event.target.value;
                    field.onChange(raw === '' ? Number.NaN : Number(raw));
                  }}
                  data-testid="machine-form-grpc-port"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={control}
          name="proxyPort"
          render={({ field }) => (
            <FormItem>
              <FormLabel>代理端口</FormLabel>
              <FormControl>
                <Input
                  type="number"
                  inputMode="numeric"
                  placeholder={portPlaceholder}
                  disabled={isSubmitting}
                  name={field.name}
                  ref={field.ref}
                  onBlur={field.onBlur}
                  value={typeof field.value === 'number' && !Number.isNaN(field.value) ? field.value : ''}
                  onChange={(event) => {
                    const raw = event.target.value;
                    field.onChange(raw === '' ? Number.NaN : Number(raw));
                  }}
                  data-testid="machine-form-proxy-port"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>

      <FormField
        control={control}
        name="maxInstances"
        render={({ field }) => (
          <FormItem>
            <FormLabel>最大实例数 *</FormLabel>
            <FormControl>
              <Input
                type="number"
                inputMode="numeric"
                placeholder="10"
                disabled={isSubmitting}
                name={field.name}
                ref={field.ref}
                onBlur={field.onBlur}
                value={typeof field.value === 'number' && !Number.isNaN(field.value) ? field.value : ''}
                onChange={(event) => {
                  const raw = event.target.value;
                  field.onChange(raw === '' ? Number.NaN : Number(raw));
                }}
                data-testid="machine-form-max-instances"
              />
            </FormControl>
            <FormDescription>这台机器最多能同时开多少个浏览器实例</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={control}
        name="schedulingTier"
        render={({ field }) => (
          <FormItem>
            <FormLabel>调度档位</FormLabel>
            <Select value={field.value} onValueChange={field.onChange} disabled={isSubmitting}>
              <FormControl>
                <SelectTrigger data-testid="machine-form-scheduling-tier" className="w-full">
                  <SelectValue />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {SCHEDULING_TIER_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormDescription>决定这台机器什么时候接新会话；云端网关建议兜底，别抢本地机器的活</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
    </>
  );
}

/** 编辑表单顶部的只读展示：机器类型由机器端注册自报，管理员不可改 */
export function MachineBackendReadonly({ backendType }: { backendType: string | undefined }) {
  if (!backendType) return null;
  const view = machineBackendView(backendType);
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium text-foreground">机器类型</p>
      <p className="text-sm text-muted-foreground">{view.label}（机器端注册时自报，不可修改）</p>
    </div>
  );
}
