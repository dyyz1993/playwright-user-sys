import { zodResolver } from '@hookform/resolvers/zod';
import { CircleUserRound, LoaderCircle } from 'lucide-react';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { CurrentUser } from '@/api/queries';
import { CopyButton } from '@/components/shared/CopyButton';
import { ErrorState } from '@/components/shared/ErrorState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime } from '@/lib/format';
import { roleView } from '@/lib/status-labels';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import { useUpdateProfile } from '../api';
import { profileFormSchema } from '../schemas';
import type { ProfileFormValues } from '../types';

type ProfileInfoCardProps = {
  user: CurrentUser | null | undefined;
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
};

export function ProfileInfoCard({ user, isPending, isError, onRetry }: ProfileInfoCardProps) {
  const updateProfile = useUpdateProfile();
  const showSkeleton = useDelayedPending(isPending);

  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(profileFormSchema),
    mode: 'onBlur',
    defaultValues: {
      email: user?.email ?? '',
      webhook_url: user?.webhook_url ?? '',
    },
  });

  useEffect(() => {
    if (!user) return;
    form.reset({
      email: user.email ?? '',
      webhook_url: user.webhook_url ?? '',
    });
  }, [user, form]);

  const onSubmit = async (values: ProfileFormValues) => {
    try {
      await updateProfile.mutateAsync({
        email: values.email,
        webhook_url: values.webhook_url,
      });
      toast.success('资料已保存');
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : '保存资料失败';
      toast.error(message);
    }
  };

  const roleBadge = roleView(user?.role);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <CircleUserRound aria-hidden className="h-4 w-4 text-muted-foreground" />
          账号信息
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {isError ? (
          <ErrorState title="账号信息加载失败" onRetry={onRetry} compact />
        ) : showSkeleton || !user ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Skeleton className="h-12 w-12 rounded-full" />
              <div className="space-y-2">
                <Skeleton className="h-5 w-32" />
                <Skeleton className="h-4 w-20" />
              </div>
            </div>
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : (
          <>
            <div className="space-y-4 border-b pb-5">
              <div className="flex items-center gap-3">
                <UserAvatar username={user.username} size="md" />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span data-testid="profile-username" className="truncate text-base font-semibold">
                      {user.username}
                    </span>
                    <StatusBadge tone={roleBadge.tone} testId="profile-role">
                      {roleBadge.label}
                    </StatusBadge>
                  </div>
                </div>
              </div>

              <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-[120px_1fr]">
                <dt className="text-muted-foreground">ID</dt>
                <dd className="flex items-center gap-1 font-medium tabular-nums">
                  <span data-testid="profile-id">{user.id}</span>
                  <CopyButton value={String(user.id)} />
                </dd>

                <dt className="text-muted-foreground">创建时间</dt>
                <dd className="tabular-nums">{formatDateTime(user.created_at)}</dd>

                <dt className="text-muted-foreground">邮箱</dt>
                <dd className="break-all">{user.email || '未设置'}</dd>

                <dt className="text-muted-foreground">Webhook URL</dt>
                <dd className="break-all">{user.webhook_url || '未设置'}</dd>
              </dl>
            </div>

            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
                <div className="space-y-1.5">
                  <label htmlFor="profile-readonly-username" className="text-sm font-medium leading-none">
                    用户名
                  </label>
                  <Input id="profile-readonly-username" value={user.username} readOnly disabled />
                  <p className="text-xs text-muted-foreground">用户名不可修改</p>
                </div>

                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>邮箱（选填）</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          type="email"
                          placeholder="name@example.com"
                          disabled={updateProfile.isPending}
                          data-testid="profile-email"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="webhook_url"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Webhook URL</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          type="url"
                          placeholder="https://example.com/webhook"
                          disabled={updateProfile.isPending}
                          data-testid="profile-webhook"
                        />
                      </FormControl>
                      <FormDescription>会话结束时，系统会向该地址发送通知</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="flex justify-end">
                  <Button
                    type="submit"
                    disabled={!form.formState.isDirty || updateProfile.isPending}
                    data-testid="profile-save"
                  >
                    {updateProfile.isPending ? (
                      <>
                        <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                        保存中…
                      </>
                    ) : (
                      '保存资料'
                    )}
                  </Button>
                </div>
              </form>
            </Form>
          </>
        )}
      </CardContent>
    </Card>
  );
}
