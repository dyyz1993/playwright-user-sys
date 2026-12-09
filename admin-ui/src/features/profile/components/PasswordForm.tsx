import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff, LoaderCircle, LockKeyhole } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { ApiError } from '@/api/errors';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { useChangePassword } from '../api';
import { changePasswordFormSchema } from '../schemas';
import type { ChangePasswordFormValues } from '../types';

export function PasswordForm() {
  const [showNewPassword, setShowNewPassword] = useState(false);
  const changePassword = useChangePassword();

  const form = useForm<ChangePasswordFormValues>({
    resolver: zodResolver(changePasswordFormSchema),
    mode: 'onBlur',
    defaultValues: {
      current_password: '',
      new_password: '',
      confirm_password: '',
    },
  });

  const onSubmit = async (values: ChangePasswordFormValues) => {
    try {
      await changePassword.mutateAsync({
        current_password: values.current_password,
        new_password: values.new_password,
      });
      toast.success('密码已修改');
      form.reset();
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        toast.error('修改密码过于频繁，请 1 分钟后再试');
      } else {
        const message = error instanceof Error && error.message ? error.message : '修改密码失败';
        toast.error(message);
      }
      form.setFocus('current_password');
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <LockKeyhole aria-hidden className="h-4 w-4 text-muted-foreground" />
          修改密码
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
            <FormField
              control={form.control}
              name="current_password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>当前密码</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type="password"
                      autoComplete="current-password"
                      disabled={changePassword.isPending}
                      data-testid="profile-current-password"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="new_password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>新密码</FormLabel>
                  {/* FormControl 直接包住 Input，id 落在 input 上 label 才关联得上；眼睛按钮留在输入框右侧的定位容器里 */}
                  <div className="relative">
                    <FormControl>
                      <Input
                        {...field}
                        type={showNewPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        className="pr-10"
                        disabled={changePassword.isPending}
                        data-testid="profile-new-password"
                      />
                    </FormControl>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="absolute top-1/2 right-1 h-7 w-7 -translate-y-1/2"
                      aria-label={showNewPassword ? '隐藏新密码' : '显示新密码'}
                      data-testid="profile-new-password-toggle"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                    >
                      {showNewPassword ? (
                        <EyeOff aria-hidden className="h-4 w-4" />
                      ) : (
                        <Eye aria-hidden className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="confirm_password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>确认新密码</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type={showNewPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      disabled={changePassword.isPending}
                      data-testid="profile-confirm-password"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="flex justify-end">
              <Button type="submit" disabled={changePassword.isPending} data-testid="profile-password-submit">
                {changePassword.isPending ? (
                  <>
                    <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                    提交中…
                  </>
                ) : (
                  '修改密码'
                )}
              </Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
