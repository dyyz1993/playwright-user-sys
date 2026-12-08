import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiError } from '@/api/errors';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { shortId } from '@/lib/format';
import { useReleaseSession } from '../api';
import { isSessionActive } from '../utils';

export type SessionEndDialogTarget = {
  id: string;
  status: string;
};

export type SessionEndDialogProps = {
  session: SessionEndDialogTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNotFound?: () => void;
};

export function SessionEndDialog({ session, open, onOpenChange, onNotFound }: SessionEndDialogProps) {
  const release = useReleaseSession();
  const queryClient = useQueryClient();

  if (!session) return null;

  const short = shortId(session.id);
  const description = isSessionActive(session.status)
    ? `会话 ${short} 的浏览器实例会立即关闭并停止计费，正在使用的人会断开连接。此操作无法撤销`
    : `会话 ${short} 在机器上可能还留着浏览器实例，结束后会被关闭。此操作无法撤销`;

  const handleConfirm = async () => {
    try {
      await release.mutateAsync(session.id);
      onOpenChange(false);
      toast.success('会话已结束');
    } catch (error) {
      onOpenChange(false);
      if (error instanceof ApiError) {
        // 409 session_already_finished 视为结果已达成，按成功处理，不把错误码暴露给界面
        if (error.status === 409 && error.message === 'session_already_finished') {
          toast.success('会话已结束');
          void queryClient.invalidateQueries({ queryKey: ['sessions'] });
          void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
          void queryClient.invalidateQueries({ queryKey: ['users'] });
          void queryClient.invalidateQueries({ queryKey: ['credits'] });
          return;
        }
        if (error.status === 404) {
          toast.error('会话不存在或已被删除');
          void queryClient.invalidateQueries({ queryKey: ['sessions'] });
          onNotFound?.();
          return;
        }
        toast.error(`结束会话失败：${error.message}`);
        return;
      }
      toast.error('结束会话失败');
    }
  };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="结束这个会话？"
      description={description}
      cancelText="取消"
      confirmText="结束会话"
      destructive
      loading={release.isPending}
      onConfirm={handleConfirm}
      testId="session-confirm-release"
    />
  );
}
