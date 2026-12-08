import { Eye, EyeOff, LoaderCircle, Plus, RefreshCw } from 'lucide-react';
import type { RefObject } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { generateRandomPassword } from '@/lib/password';
import type { QuickCreateUserFormData, QuickCreateUserFormInput } from '../schemas';

export type QuickCreateUserFormProps = {
  form: UseFormReturn<QuickCreateUserFormInput, unknown, QuickCreateUserFormData>;
  showPassword: boolean;
  submitting: boolean;
  /** 用户名输入框：对话框打开时焦点落在它上面 */
  usernameInputRef: RefObject<HTMLInputElement | null>;
  onTogglePassword: () => void;
  onCancel: () => void;
  onSubmit: (values: QuickCreateUserFormData) => Promise<void>;
};

/** 新建用户的表单：用户名、初始密码（预填随机值，可「换一个」）、邮箱、角色、初始积分；校验失败时字段下方红字 */
export function QuickCreateUserForm({
  form,
  showPassword,
  submitting,
  usernameInputRef,
  onTogglePassword,
  onCancel,
  onSubmit,
}: QuickCreateUserFormProps) {
  return (
    <Form {...form}>
      <form onSubmit={(event) => void form.handleSubmit(onSubmit)(event)} noValidate className="space-y-4">
        <DialogHeader>
          <DialogTitle>新建用户</DialogTitle>
          <DialogDescription className="sr-only">填写用户信息以创建新账号</DialogDescription>
        </DialogHeader>

        <FormField
          control={form.control}
          name="username"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                用户名 <span className="text-destructive">*</span>
              </FormLabel>
              <FormControl>
                <Input
                  {...field}
                  ref={(node) => {
                    field.ref(node);
                    usernameInputRef.current = node;
                  }}
                  data-testid="quick-create-username"
                  placeholder="例如 test_alice"
                  disabled={submitting}
                  autoComplete="off"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center justify-between gap-2">
                <FormLabel>
                  初始密码 <span className="text-destructive">*</span>
                </FormLabel>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-testid="quick-create-regenerate"
                  aria-label="换一个密码"
                  disabled={submitting}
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
              <FormControl>
                <div className="relative">
                  <Input
                    {...field}
                    type={showPassword ? 'text' : 'password'}
                    data-testid="quick-create-password"
                    disabled={submitting}
                    className="pr-9 font-mono"
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    data-testid="quick-create-password-toggle"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    disabled={submitting}
                    onClick={onTogglePassword}
                    className="absolute top-1/2 right-2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {showPassword ? (
                      <EyeOff aria-hidden className="h-4 w-4" />
                    ) : (
                      <Eye aria-hidden className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </FormControl>
              <FormDescription className="text-xs">8～100 个字符，需包含大写字母、小写字母和数字</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>邮箱</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  type="email"
                  data-testid="quick-create-email"
                  placeholder="选填"
                  disabled={submitting}
                  autoComplete="off"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="role"
            render={({ field }) => (
              <FormItem>
                <FormLabel>角色</FormLabel>
                <Select value={field.value} onValueChange={field.onChange} disabled={submitting}>
                  <FormControl>
                    <SelectTrigger data-testid="quick-create-role" className="w-full">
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
                  <Input {...field} inputMode="numeric" data-testid="quick-create-credits" disabled={submitting} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <DialogFooter className="pt-2">
          <Button
            type="button"
            variant="outline"
            data-testid="quick-create-cancel"
            disabled={submitting}
            onClick={onCancel}
          >
            取消
          </Button>
          <Button type="submit" data-testid="quick-create-submit" disabled={submitting}>
            {submitting ? (
              <>
                <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                创建中…
              </>
            ) : (
              <>
                <Plus aria-hidden className="h-4 w-4" />
                创建
              </>
            )}
          </Button>
        </DialogFooter>
      </form>
    </Form>
  );
}
