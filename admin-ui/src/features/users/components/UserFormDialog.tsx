import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { useCurrentUser } from '@/api/queries';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { ErrorState } from '@/components/shared/ErrorState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useUpdateUser, useUserDetail } from '../api';
import { userEditFormSchema, type UserEditFormValues } from '../schemas';
import type { UserDetail, UserTarget } from '../types';
import { getChangedFields } from '../utils';
import { UserEditForm } from './UserEditForm';

export type UserFormDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: UserTarget | null;
};

function toInitialValues(detail: UserDetail): UserEditFormValues {
  const role: UserEditFormValues['role'] = detail.role === 'admin' ? 'admin' : 'user';
  const status: UserEditFormValues['status'] =
    detail.status === 'inactive' ? 'inactive' : detail.status === 'suspended' ? 'suspended' : 'active';
  return {
    email: detail.email ?? '',
    role,
    status,
    webhook_url: detail.webhook_url ?? '',
    password: '',
    allowCloud: detail.allow_cloud,
  };
}

const EMPTY_VALUES: UserEditFormValues = {
  email: '',
  role: 'user',
  status: 'active',
  webhook_url: '',
  password: '',
  allowCloud: false,
};

export function UserFormDialog({ open, onOpenChange, user }: UserFormDialogProps) {
  const { data: currentUser } = useCurrentUser();
  const detailQuery = useUserDetail(open && user ? user.id : null);
  const updateMutation = useUpdateUser();

  const [initialValues, setInitialValues] = useState<UserEditFormValues>(EMPTY_VALUES);
  const [discardOpen, setDiscardOpen] = useState(false);

  const form = useForm<UserEditFormValues>({
    resolver: zodResolver(userEditFormSchema),
    mode: 'onBlur',
    defaultValues: EMPTY_VALUES,
  });

  useEffect(() => {
    if (!open) {
      setDiscardOpen(false);
      return;
    }
    if (detailQuery.data) {
      const init = toInitialValues(detailQuery.data);
      setInitialValues(init);
      form.reset(init);
    }
  }, [open, detailQuery.data, form]);

  const currentValues = form.watch();
  const hasChanges = detailQuery.data ? Object.keys(getChangedFields(initialValues, currentValues)).length > 0 : false;
  const isEditingSelf = Boolean(user && currentUser && currentUser.id === user.id);

  const requestClose = () => {
    if (updateMutation.isPending) return;
    if (hasChanges) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  };

  const onSubmit = async (values: UserEditFormValues) => {
    if (!user || updateMutation.isPending) return;
    const body = getChangedFields(initialValues, values);
    if (Object.keys(body).length === 0) return;
    try {
      await updateMutation.mutateAsync({ id: user.id, body });
      onOpenChange(false);
      toast.success(`已保存「${user.username}」的修改`);
    } catch (error) {
      toast.error(toApiError(undefined, error).message, { duration: 6000 });
    }
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) requestClose();
        }}
      >
        <DialogContent
          className="sm:max-w-[520px]"
          onEscapeKeyDown={(event) => {
            if (updateMutation.isPending) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (updateMutation.isPending) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>编辑用户</DialogTitle>
          </DialogHeader>

          {detailQuery.isPending ? (
            <div data-testid="user-form-skeleton" className="space-y-3 py-2" aria-busy="true">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : detailQuery.error || !detailQuery.data ? (
            <div className="space-y-4">
              <ErrorState
                title="用户信息加载失败"
                message={detailQuery.error?.message}
                onRetry={() => void detailQuery.refetch()}
                testId="user-form-error"
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                  取消
                </Button>
                <Button type="button" disabled data-testid="user-form-submit">
                  保存
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <UserEditForm
              form={form}
              username={detailQuery.data.username}
              initialValues={initialValues}
              isEditingSelf={isEditingSelf}
              hasChanges={hasChanges}
              submitting={updateMutation.isPending}
              onCancel={requestClose}
              onSubmit={onSubmit}
            />
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃未保存的修改？"
        description="关闭后已填写的内容不会保存。"
        cancelText="继续编辑"
        confirmText="放弃"
        destructive
        onConfirm={() => {
          setDiscardOpen(false);
          form.reset(initialValues);
          onOpenChange(false);
        }}
        testId="discard-dialog"
      />
    </>
  );
}
