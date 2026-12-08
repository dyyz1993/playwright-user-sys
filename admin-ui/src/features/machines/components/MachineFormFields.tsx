import type { Control } from 'react-hook-form';
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import type { MachineFormInput, MachineFormValues } from '../schemas';

export type MachineFormFieldsProps = {
  control: Control<MachineFormInput, unknown, MachineFormValues>;
  isEdit: boolean;
  isSubmitting: boolean;
};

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
    </>
  );
}
