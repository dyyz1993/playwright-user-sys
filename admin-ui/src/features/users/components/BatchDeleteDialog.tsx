import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { formatUserNameSummary } from '../utils';

export type BatchDeleteDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  users: { id: number; username: string }[];
  loading: boolean;
  onConfirm: () => void | Promise<void>;
};

export function BatchDeleteDialog({ open, onOpenChange, users, loading, onConfirm }: BatchDeleteDialogProps) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`删除 ${users.length} 个用户？`}
      description="删除后不可恢复。这些用户的会话记录和积分流水会保留。有进行中会话的用户和管理员账号无法删除，会列为失败项。"
      confirmText="删除"
      cancelText="取消"
      destructive
      loading={loading}
      onConfirm={onConfirm}
      testId="batch-delete-confirm"
    >
      {users.length > 0 ? (
        <p className="rounded-md bg-muted px-3 py-2 text-xs leading-relaxed text-neutral-text">
          {formatUserNameSummary(users)}
        </p>
      ) : null}
    </ConfirmDialog>
  );
}
