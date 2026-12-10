import { Eye, EyeOff, Info, LoaderCircle, Save } from 'lucide-react';
import { useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { UserEditFormValues } from '../schemas';

export type UserEditFormProps = {
  form: UseFormReturn<UserEditFormValues>;
  username: string;
  initialValues: UserEditFormValues;
  isEditingSelf: boolean;
  hasChanges: boolean;
  submitting: boolean;
  onCancel: () => void;
  onSubmit: (values: UserEditFormValues) => void | Promise<void>;
};

export function UserEditForm({
  form,
  username,
  initialValues,
  isEditingSelf,
  hasChanges,
  submitting,
  onCancel,
  onSubmit,
}: UserEditFormProps) {
  const [showPassword, setShowPassword] = useState(false);
  const currentValues = form.watch();
  const emailWillClear = Boolean(initialValues.email) && currentValues.email.trim() === '';
  const webhookWillClear = Boolean(initialValues.webhook_url) && currentValues.webhook_url.trim() === '';

  return (
    <Form {...form}>
      <form onSubmit={(e) => void form.handleSubmit(onSubmit)(e)} noValidate className="space-y-4">
        {isEditingSelf ? (
          <Alert data-testid="user-form-self-warning" className="border-info/30 bg-info/10 text-info-text">
            <Info aria-hidden className="h-4 w-4" />
            <AlertDescription className="text-info-text">
              你正在修改自己的账号：把自己降为普通用户或停用后，将立即失去管理后台的访问权限
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">用户名</p>
          <p className="text-sm text-foreground">{username}</p>
          <p className="text-xs text-muted-foreground">用户名不可修改</p>
        </div>

        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>邮箱</FormLabel>
              <div className="flex items-center gap-2">
                <FormControl>
                  <Input {...field} type="email" autoFocus data-testid="user-form-email" disabled={submitting} />
                </FormControl>
                {field.value ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="user-form-email-clear"
                    disabled={submitting}
                    onClick={() => form.setValue('email', '', { shouldDirty: true, shouldValidate: true })}
                  >
                    清除
                  </Button>
                ) : null}
              </div>
              <FormDescription className={emailWillClear ? 'text-xs text-warning-text' : 'text-xs'}>
                {emailWillClear ? '保存后将清空' : '留空保持不变'}
              </FormDescription>
              <FormMessage data-testid="user-form-field-error-email" />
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
                <Select value={field.value} onValueChange={field.onChange} disabled={submitting}>
                  <FormControl>
                    <SelectTrigger data-testid="user-form-role" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="user">普通用户</SelectItem>
                    <SelectItem value="admin">管理员</SelectItem>
                  </SelectContent>
                </Select>
                <FormMessage data-testid="user-form-field-error-role" />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="status"
            render={({ field }) => (
              <FormItem>
                <FormLabel>状态</FormLabel>
                <Select value={field.value} onValueChange={field.onChange} disabled={submitting}>
                  <FormControl>
                    <SelectTrigger data-testid="user-form-status" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="active">正常</SelectItem>
                    <SelectItem value="inactive">已停用</SelectItem>
                    {initialValues.status === 'suspended' ? <SelectItem value="suspended">已封禁</SelectItem> : null}
                  </SelectContent>
                </Select>
                <FormMessage data-testid="user-form-field-error-status" />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="allowCloud"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2.5">
                <div className="space-y-0.5">
                  <FormLabel>允许使用云端浏览器</FormLabel>
                  <FormDescription className="text-xs">
                    开启后该账号的会话在本地机器没有空位时可落到云端网关；云端会话不支持文件上传和共享登录态
                  </FormDescription>
                </div>
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    disabled={submitting}
                    data-testid="user-form-allow-cloud"
                  />
                </FormControl>
              </div>
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="webhook_url"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Webhook URL</FormLabel>
              <div className="flex items-center gap-2">
                <FormControl>
                  <Input
                    {...field}
                    placeholder="https://example.com/webhook"
                    data-testid="user-form-webhook"
                    disabled={submitting}
                  />
                </FormControl>
                {field.value ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="user-form-webhook-clear"
                    disabled={submitting}
                    onClick={() => form.setValue('webhook_url', '', { shouldDirty: true, shouldValidate: true })}
                  >
                    清除
                  </Button>
                ) : null}
              </div>
              <FormDescription className={webhookWillClear ? 'text-xs text-warning-text' : 'text-xs'}>
                {webhookWillClear ? '保存后将清空' : '留空保持不变'}
              </FormDescription>
              <FormMessage data-testid="user-form-field-error-webhook_url" />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>新密码</FormLabel>
              <div className="relative">
                <FormControl>
                  <Input
                    {...field}
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    data-testid="user-form-new-password"
                    disabled={submitting}
                    className="pr-10"
                  />
                </FormControl>
                <button
                  type="button"
                  data-testid="user-form-new-password-toggle"
                  aria-label={showPassword ? '隐藏新密码' : '显示新密码'}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? <EyeOff aria-hidden className="h-4 w-4" /> : <Eye aria-hidden className="h-4 w-4" />}
                </button>
              </div>
              <FormDescription className="text-xs">
                留空保持不变；8～100 个字符，需包含大写字母、小写字母和数字
              </FormDescription>
              <FormMessage data-testid="user-form-field-error-password" />
            </FormItem>
          )}
        />

        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            data-testid="user-form-cancel"
            disabled={submitting}
            onClick={onCancel}
          >
            取消
          </Button>
          <Button type="submit" data-testid="user-form-submit" disabled={!hasChanges || submitting}>
            {submitting ? (
              <>
                <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                保存中…
              </>
            ) : (
              <>
                <Save aria-hidden className="h-4 w-4" />
                保存
              </>
            )}
          </Button>
        </DialogFooter>
      </form>
    </Form>
  );
}
