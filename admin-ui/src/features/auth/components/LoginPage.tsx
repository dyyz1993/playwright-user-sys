import { zodResolver } from '@hookform/resolvers/zod';
import { CircleAlert, Eye, EyeOff, LoaderCircle, LockKeyhole, LogIn, MonitorPlay, User } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useSearchParams } from 'react-router-dom';
import { ApiError, toApiError } from '@/api/errors';
import { useCurrentUser } from '@/api/queries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useLogin } from '../api';
import { LOGIN_RATE_LIMIT_MESSAGE } from '../constants';
import { loginFormSchema, type LoginFormValues } from '../schemas';
import { homePathFor } from '../utils';

export default function LoginPage() {
  const [searchParams] = useSearchParams();
  const { data: user, isSuccess, isPending, isFetching } = useCurrentUser();
  const login = useLogin();
  const [showPassword, setShowPassword] = useState(false);

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(loginFormSchema),
    defaultValues: { username: '', password: '' },
  });

  useEffect(() => {
    document.title = '登录 · 管理后台';
  }, []);

  // 自动跳转前必须等 current-user 的重新验证结束（isFetching）：登出后这里可能还读到
  // 失效标记前的旧缓存，立刻弹回受保护页会让守卫重新拉取拿到 401，抢在 /login 落地前
  // 带上 returnTo 重定向（AC-auth-21）
  if (isSuccess && user && !isFetching) {
    return <Navigate to={homePathFor(user, searchParams)} replace />;
  }

  const currentYear = new Date().getFullYear();

  const onSubmit = async (values: LoginFormValues) => {
    if (login.isPending) return;
    form.clearErrors('root');
    try {
      await login.mutateAsync(values);
    } catch (error) {
      const apiError = error instanceof ApiError ? error : toApiError(undefined, error);
      const message = apiError.status === 429 ? LOGIN_RATE_LIMIT_MESSAGE : apiError.message;
      form.setError('root', { message });
      if (apiError.status === 401) {
        form.setValue('password', '');
      }
      form.setFocus('password');
    }
  };

  return (
    <div className="flex w-full flex-col items-center">
      {isPending ? (
        <Card data-testid="login-skeleton" role="status" aria-label="正在加载" className="w-full p-6">
          <div className="space-y-4">
            <div className="flex flex-col items-center space-y-2">
              <Skeleton className="h-8 w-8 rounded-md" />
              <Skeleton className="h-6 w-48" />
              <Skeleton className="h-4 w-20" />
            </div>
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
          </div>
        </Card>
      ) : (
        <Card data-testid="login-card" className="w-full py-6">
          <CardContent className="space-y-5 px-6">
            <div className="flex flex-col items-center text-center">
              <MonitorPlay aria-hidden className="mb-2 h-8 w-8 text-primary" />
              <h1 className="text-lg font-bold text-foreground">Playwright 用户管理系统</h1>
              <p className="mt-0.5 text-sm text-muted-foreground">管理后台</p>
            </div>

            {form.formState.errors.root ? (
              <Alert variant="destructive" data-testid="login-error" role="alert">
                <CircleAlert aria-hidden className="h-4 w-4" />
                <AlertDescription>{form.formState.errors.root.message}</AlertDescription>
              </Alert>
            ) : null}

            <Form {...form}>
              <form onSubmit={(event) => void form.handleSubmit(onSubmit)(event)} noValidate className="space-y-4">
                <FormField
                  control={form.control}
                  name="username"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>用户名</FormLabel>
                      <FormControl>
                        <div className="relative">
                          <User
                            aria-hidden
                            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                          />
                          <Input
                            {...field}
                            data-testid="login-username"
                            placeholder="请输入用户名"
                            autoComplete="username"
                            autoFocus
                            disabled={login.isPending}
                            className="h-11 pl-9"
                            onChange={(e) => {
                              if (form.formState.errors.root) form.clearErrors('root');
                              field.onChange(e);
                            }}
                          />
                        </div>
                      </FormControl>
                      <FormMessage data-testid="login-field-error-username" />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>密码</FormLabel>
                      <FormControl>
                        <div className="relative">
                          <LockKeyhole
                            aria-hidden
                            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                          />
                          <Input
                            {...field}
                            type={showPassword ? 'text' : 'password'}
                            data-testid="login-password"
                            placeholder="请输入密码"
                            autoComplete="current-password"
                            disabled={login.isPending}
                            className="h-11 pl-9 pr-11"
                            onChange={(e) => {
                              if (form.formState.errors.root) form.clearErrors('root');
                              field.onChange(e);
                            }}
                          />
                          <button
                            type="button"
                            data-testid="login-password-toggle"
                            aria-label={showPassword ? '隐藏密码' : '显示密码'}
                            disabled={login.isPending}
                            onClick={() => setShowPassword((prev) => !prev)}
                            className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-50"
                          >
                            {showPassword ? (
                              <EyeOff aria-hidden className="h-4 w-4" />
                            ) : (
                              <Eye aria-hidden className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      </FormControl>
                      <FormMessage data-testid="login-field-error-password" />
                    </FormItem>
                  )}
                />

                <Button type="submit" data-testid="login-submit" className="h-11 w-full" disabled={login.isPending}>
                  {login.isPending ? (
                    <>
                      <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                      登录中…
                    </>
                  ) : (
                    <>
                      <LogIn aria-hidden className="h-4 w-4" />
                      登录
                    </>
                  )}
                </Button>
              </form>
            </Form>
          </CardContent>
        </Card>
      )}

      <p data-testid="login-footer" className="mt-4 text-center text-xs text-neutral-text">
        © {currentYear} Playwright 用户管理系统. 保留所有权利.
      </p>
    </div>
  );
}
