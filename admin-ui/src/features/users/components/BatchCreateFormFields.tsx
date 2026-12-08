import { Eye, EyeOff, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { generateRandomPassword } from '@/lib/password';
import { BATCH_PREFIX_MAX, BATCH_PREFIX_MIN } from '../constants';
import type { BatchCreateUsersFormInput, BatchCreateUsersFormValues } from '../schemas';

const PREFIX_PATTERN = /^[A-Za-z0-9_-]+$/;

export type BatchCreateFormFieldsProps = {
  form: UseFormReturn<BatchCreateUsersFormInput, unknown, BatchCreateUsersFormValues>;
  onCancel: () => void;
  onSubmit: (values: BatchCreateUsersFormValues) => void | Promise<void>;
};

export function BatchCreateFormFields({ form, onCancel, onSubmit }: BatchCreateFormFieldsProps) {
  const [showPassword, setShowPassword] = useState(false);
  const values = form.watch();

  const trimmedPrefix = values.prefix.trim();
  const prefixValid =
    trimmedPrefix.length >= BATCH_PREFIX_MIN &&
    trimmedPrefix.length <= BATCH_PREFIX_MAX &&
    PREFIX_PATTERN.test(trimmedPrefix);
  const displayPrefix = prefixValid ? trimmedPrefix : '<前缀>';
  const parsedCount = Number.parseInt(String(values.count), 10);
  const prefixHint =
    parsedCount === 1 ? `将创建 ${displayPrefix}-01` : `将创建 ${displayPrefix}-01、${displayPrefix}-02 …`;

  return (
    <Form {...form}>
      <form onSubmit={(e) => void form.handleSubmit(onSubmit)(e)} noValidate className="space-y-4">
        <FormField
          control={form.control}
          name="count"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                数量 <span className="text-destructive">*</span>
              </FormLabel>
              <FormControl>
                <Input
                  {...field}
                  value={String(field.value)}
                  type="text"
                  inputMode="numeric"
                  autoFocus
                  data-testid="users-batch-create-count"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="prefix"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                用户名前缀 <span className="text-destructive">*</span>
              </FormLabel>
              <FormControl>
                <Input {...field} placeholder="例如 zhang" data-testid="users-batch-create-prefix" />
              </FormControl>
              <FormDescription data-testid="users-batch-create-prefix-hint" className="text-xs">
                {prefixHint}
              </FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="role"
            render={({ field }) => (
              <FormItem>
                <FormLabel>角色</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger data-testid="users-batch-create-role" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="user">普通用户</SelectItem>
                    <SelectItem value="admin">管理员</SelectItem>
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="credits"
            render={({ field }) => (
              <FormItem>
                <FormLabel>初始积分</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    value={String(field.value)}
                    type="text"
                    inputMode="numeric"
                    data-testid="users-batch-create-credits"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="passwordMode"
          render={({ field }) => (
            <FormItem>
              <FormLabel>密码</FormLabel>
              <FormControl>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  value={field.value}
                  data-testid="users-batch-create-password-mode"
                  onValueChange={(next) => {
                    if (next === 'random' || next === 'shared') field.onChange(next);
                  }}
                  className="w-full justify-start"
                >
                  <ToggleGroupItem
                    value="random"
                    data-value="random"
                    aria-pressed={field.value === 'random'}
                    className="flex-1"
                  >
                    每个用户随机生成
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="shared"
                    data-value="shared"
                    aria-pressed={field.value === 'shared'}
                    className="flex-1"
                  >
                    全部使用同一个密码
                  </ToggleGroupItem>
                </ToggleGroup>
              </FormControl>
            </FormItem>
          )}
        />

        {values.passwordMode === 'shared' ? (
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <FormControl>
                      <Input
                        {...field}
                        type={showPassword ? 'text' : 'password'}
                        data-testid="users-batch-create-password"
                        className="pr-10 font-mono"
                      />
                    </FormControl>
                    <button
                      type="button"
                      data-testid="users-batch-create-password-toggle"
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      {showPassword ? (
                        <EyeOff aria-hidden className="h-4 w-4" />
                      ) : (
                        <Eye aria-hidden className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="users-batch-create-regenerate"
                    onClick={() =>
                      form.setValue('password', generateRandomPassword(), {
                        shouldDirty: true,
                        shouldValidate: true,
                      })
                    }
                  >
                    <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                    换一个
                  </Button>
                </div>
                <FormDescription className="text-xs">8～100 个字符，需包含大写字母、小写字母和数字</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" data-testid="users-batch-create-cancel" onClick={onCancel}>
            取消
          </Button>
          <Button type="submit" data-testid="users-batch-create-submit">
            <Plus aria-hidden className="h-4 w-4" />
            创建
          </Button>
        </DialogFooter>
      </form>
    </Form>
  );
}
