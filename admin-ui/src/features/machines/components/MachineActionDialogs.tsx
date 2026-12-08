import { useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError } from '@/api/errors';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { useDeleteMachine, useRestartMachine } from '../api';
import type { MachineAction, MachineActionTarget } from '../types';

export type MachineActionDialogsProps = {
  machine: MachineActionTarget | null;
  action: Exclude<MachineAction, 'offline'> | null;
  onClose: () => void;
  onDone: (action: MachineAction, machine: MachineActionTarget) => void;
};

export function MachineActionDialogs({ machine, action, onClose, onDone }: MachineActionDialogsProps) {
  const queryClient = useQueryClient();
  const restartMutation = useRestartMachine();
  const deleteMutation = useDeleteMachine();

  const handleRestart = async () => {
    if (!machine) return;
    try {
      await restartMutation.mutateAsync(machine.id);
      toast.success('重启命令已发送');
      onDone('restart', machine);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      toast.error(`重启失败：${msg}`, { duration: 6000 });
      onClose();
      void queryClient.invalidateQueries({ queryKey: ['machines'] });
    }
  };

  const handleDelete = async () => {
    if (!machine) return;
    try {
      await deleteMutation.mutateAsync(machine.id);
      toast.success('机器已删除');
      onDone('delete', machine);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      toast.error(`删除失败：${msg}`, { duration: 6000 });
      onClose();
      if (err instanceof ApiError && err.status === 404) {
        void queryClient.invalidateQueries({ queryKey: ['machines'] });
      }
    }
  };

  const restartOpen = Boolean(machine && action === 'restart');
  const deleteOpen = Boolean(machine && action === 'delete');
  const hasInstances = (machine?.instanceCount ?? 0) > 0;

  return (
    <>
      <ConfirmDialog
        open={restartOpen}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        title={machine ? `重启机器「${machine.hostname}」？` : '重启机器？'}
        description={
          hasInstances
            ? `这台机器上现在有 ${machine?.instanceCount ?? 0} 个浏览器实例在运行。重启后它们会全部关闭，正在进行的会话会被中断；如果机器之后没有重新连上，这些会话会被结算为「异常」。重启期间这台机器在后台里显示为「离线」`
            : '重启期间这台机器在后台里显示为「离线」，重新连接后恢复为「在线」'
        }
        confirmText="重启"
        cancelText="取消"
        destructive
        loading={restartMutation.isPending}
        onConfirm={handleRestart}
        testId="machine-confirm-restart"
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        title={machine ? `删除机器「${machine.hostname}」？` : '删除机器？'}
        description="删除后不可恢复。这台机器如果还在运行，重连后会重新出现在列表里。不会停止机器端的进程；它上面正在运行的浏览器实例不会被关闭，但这些会话会失去管理：在后台里显示为「未分配」，无法再看画面或结束"
        confirmText="删除"
        cancelText="取消"
        destructive
        loading={deleteMutation.isPending}
        onConfirm={handleDelete}
        testId="machine-confirm-delete"
      >
        {hasInstances ? (
          <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm text-foreground">
            <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <p>
              这台机器上现在有 {machine?.instanceCount ?? 0}{' '}
              个浏览器实例在运行。真正要下线一台机器，请先结束它上面的会话并停止机器端服务，再回来删除
            </p>
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
