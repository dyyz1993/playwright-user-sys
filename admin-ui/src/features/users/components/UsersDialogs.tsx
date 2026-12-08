import { BatchResultDialog, type BatchFailure } from '@/components/shared/BatchResultDialog';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { QuickCreateUserDialog } from '@/components/shared/QuickCreateUserDialog';
import { useCreateUser } from '../api';
import type { BatchRechargeData, UserListItem, UserTarget } from '../types';
import { BatchCreateUsersDialog } from './BatchCreateUsersDialog';
import { BatchDeleteDialog } from './BatchDeleteDialog';
import { BatchRechargeDialog } from './BatchRechargeDialog';
import { RechargeDialog } from './RechargeDialog';
import { UserFormDialog } from './UserFormDialog';

export type BatchResultState = {
  open: boolean;
  title: string;
  succeededCount: number;
  failedCount: number;
  failures: BatchFailure[];
};

export type UsersDialogsProps = {
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
  onCreatedUser: (userId: number) => void;
  batchCreateOpen: boolean;
  onBatchCreateOpenChange: (open: boolean) => void;
  editTarget: UserTarget | null;
  onCloseEdit: () => void;
  rechargeTarget: { id: number; username: string; credits: number } | null;
  onCloseRecharge: () => void;
  deleteTarget: UserListItem | null;
  onCloseDelete: () => void;
  deleteLoading: boolean;
  onConfirmDelete: () => void | Promise<void>;
  selectedUsers: { id: number; username: string }[];
  batchRechargeOpen: boolean;
  onBatchRechargeOpenChange: (open: boolean) => void;
  onBatchRechargeDone: (result: BatchRechargeData) => void;
  batchDeleteOpen: boolean;
  onBatchDeleteOpenChange: (open: boolean) => void;
  batchDeleteLoading: boolean;
  onConfirmBatchDelete: () => void | Promise<void>;
  batchResult: BatchResultState;
  onBatchResultOpenChange: (open: boolean) => void;
};

export function UsersDialogs({
  createOpen,
  onCreateOpenChange,
  onCreatedUser,
  batchCreateOpen,
  onBatchCreateOpenChange,
  editTarget,
  onCloseEdit,
  rechargeTarget,
  onCloseRecharge,
  deleteTarget,
  onCloseDelete,
  deleteLoading,
  onConfirmDelete,
  selectedUsers,
  batchRechargeOpen,
  onBatchRechargeOpenChange,
  onBatchRechargeDone,
  batchDeleteOpen,
  onBatchDeleteOpenChange,
  batchDeleteLoading,
  onConfirmBatchDelete,
  batchResult,
  onBatchResultOpenChange,
}: UsersDialogsProps) {
  const createUser = useCreateUser();

  return (
    <>
      <QuickCreateUserDialog
        open={createOpen}
        onOpenChange={onCreateOpenChange}
        onSubmit={async (payload) => {
          const res = await createUser.mutateAsync(payload);
          return { id: res.data.id, api_key: res.data.api_key };
        }}
        onCreated={(created) => onCreatedUser(created.id)}
      />

      <UserFormDialog
        open={Boolean(editTarget)}
        onOpenChange={(next) => {
          if (!next) onCloseEdit();
        }}
        user={editTarget}
      />

      <RechargeDialog
        open={Boolean(rechargeTarget)}
        onOpenChange={(next) => {
          if (!next) onCloseRecharge();
        }}
        user={rechargeTarget}
      />

      <BatchRechargeDialog
        open={batchRechargeOpen}
        onOpenChange={onBatchRechargeOpenChange}
        users={selectedUsers}
        onDone={onBatchRechargeDone}
      />

      <BatchDeleteDialog
        open={batchDeleteOpen}
        onOpenChange={onBatchDeleteOpenChange}
        users={selectedUsers}
        loading={batchDeleteLoading}
        onConfirm={onConfirmBatchDelete}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) onCloseDelete();
        }}
        title={deleteTarget ? `删除用户「${deleteTarget.username}」？` : '删除用户？'}
        description="删除后不可恢复。该用户的会话记录和积分流水会保留。"
        confirmText="删除"
        cancelText="取消"
        destructive
        loading={deleteLoading}
        onConfirm={onConfirmDelete}
        testId="delete-user-confirm"
      />

      <BatchResultDialog
        open={batchResult.open}
        onOpenChange={onBatchResultOpenChange}
        title={batchResult.title}
        succeededCount={batchResult.succeededCount}
        failedCount={batchResult.failedCount}
        failures={batchResult.failures}
      />

      <BatchCreateUsersDialog open={batchCreateOpen} onOpenChange={onBatchCreateOpenChange} />
    </>
  );
}
