import { HeartPulse, LoaderCircle, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { BatchActionBar } from '@/components/shared/BatchActionBar';
import { BatchResultDialog, type BatchFailure } from '@/components/shared/BatchResultDialog';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useBatchCheckMachineHealth, useBatchRestartMachines } from '../api';
import type { MachineItem } from '../types';
import { canRestartMachine, getBatchAvailability, hostnameOf } from '../utils';

export type BatchResultState = {
  open: boolean;
  title: string;
  succeededCount: number;
  failedCount: number;
  failures: BatchFailure[];
};

export type MachineBatchBarProps = {
  machines: MachineItem[];
  allMachines: MachineItem[];
  checkAllOpen: boolean;
  onCheckAllOpenChange: (open: boolean) => void;
  onClear: () => void;
};

function formatTargetNames(targets: MachineItem[]): string {
  const names = targets.slice(0, 5).map((m) => m.hostname);
  const head = names.join('、');
  return targets.length > 5 ? `${head} 等 ${targets.length} 台` : head;
}

export function MachineBatchBar({
  machines,
  allMachines,
  checkAllOpen,
  onCheckAllOpenChange,
  onClear,
}: MachineBatchBarProps) {
  const batchRestart = useBatchRestartMachines();
  const batchHealth = useBatchCheckMachineHealth();
  const [restartConfirmOpen, setRestartConfirmOpen] = useState(false);
  const [resultState, setResultState] = useState<BatchResultState>({
    open: false,
    title: '',
    succeededCount: 0,
    failedCount: 0,
    failures: [],
  });

  const availability = getBatchAvailability(machines);
  const onlineSelected = machines.filter((m) => canRestartMachine(m.status));
  const offlineCount = machines.length - onlineSelected.length;
  const allOnlineMachines = allMachines.filter((m) => canRestartMachine(m.status));

  const runBatchHealth = async (targetIds: string[], clearSelection: boolean) => {
    try {
      const data = await batchHealth.mutateAsync(targetIds);
      if (clearSelection) onClear();
      const failures: BatchFailure[] = data.results
        .filter((item) => item.status !== 'healthy')
        .map((item) => ({
          id: item.machineId,
          label: hostnameOf(allMachines, item.machineId),
          error: item.error ?? '连接失败',
        }));
      setResultState({
        open: true,
        title: '健康检查结果',
        succeededCount: data.healthy,
        failedCount: data.unhealthy,
        failures,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      toast.error(`批量健康检查失败：${msg}`, { duration: 6000 });
    }
  };

  const handleConfirmBatchRestart = async () => {
    const ids = onlineSelected.map((m) => m.id);
    try {
      const data = await batchRestart.mutateAsync(ids);
      setRestartConfirmOpen(false);
      onClear();
      const failures: BatchFailure[] = data.failed.map((item) => ({
        id: item.machineId,
        label: hostnameOf(allMachines, item.machineId),
        error: item.error,
      }));
      setResultState({
        open: true,
        title: '批量重启结果',
        succeededCount: data.restarted.length,
        failedCount: data.failed.length,
        failures,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      setRestartConfirmOpen(false);
      toast.error(`批量重启失败：${msg}`, { duration: 6000 });
    }
  };

  const handleConfirmCheckAll = async () => {
    const ids = allOnlineMachines.map((m) => m.id);
    onCheckAllOpenChange(false);
    if (ids.length === 0) return;
    await runBatchHealth(ids, false);
  };

  const restartBaseDesc =
    '重启后这些机器上的浏览器实例会全部关闭，正在进行的会话会被中断；如果机器之后没有重新连上，这些会话会被结算为「异常」。重启期间它们在后台里显示为「离线」';
  const restartDescription =
    offlineCount > 0
      ? `所选 ${machines.length} 台机器里有 ${onlineSelected.length} 台在线，只会重启这 ${onlineSelected.length} 台；其余 ${offlineCount} 台不在线，不做处理。${restartBaseDesc}`
      : restartBaseDesc;

  return (
    <>
      <BatchActionBar selectedCount={machines.length} onClear={onClear}>
        <span className="text-sm text-neutral-text">（{availability.onlineCount} 台在线）</span>

        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!availability.canRestart || batchRestart.isPending}
                title={availability.restartDisabledReason ?? undefined}
                data-testid="machine-batch-restart"
                onClick={() => setRestartConfirmOpen(true)}
              >
                <RotateCw aria-hidden className="h-4 w-4" />
                批量重启
              </Button>
            </span>
          </TooltipTrigger>
          {availability.restartDisabledReason ? (
            <TooltipContent>{availability.restartDisabledReason}</TooltipContent>
          ) : null}
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!availability.canHealthCheck || batchHealth.isPending}
                title={availability.healthDisabledReason ?? undefined}
                data-testid="machine-batch-health"
                onClick={() =>
                  void runBatchHealth(
                    machines.map((m) => m.id),
                    true
                  )
                }
              >
                {batchHealth.isPending ? (
                  <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                ) : (
                  <HeartPulse aria-hidden className="h-4 w-4" />
                )}
                批量健康检查
              </Button>
            </span>
          </TooltipTrigger>
          {availability.healthDisabledReason ? (
            <TooltipContent>{availability.healthDisabledReason}</TooltipContent>
          ) : null}
        </Tooltip>
      </BatchActionBar>

      <ConfirmDialog
        open={restartConfirmOpen}
        onOpenChange={setRestartConfirmOpen}
        title={`重启 ${onlineSelected.length} 台机器？`}
        description={restartDescription}
        confirmText="重启"
        cancelText="取消"
        destructive
        loading={batchRestart.isPending}
        onConfirm={handleConfirmBatchRestart}
        testId="machine-confirm-batch-restart"
      >
        {onlineSelected.length > 0 ? (
          <p className="text-sm text-foreground">将重启：{formatTargetNames(onlineSelected)}</p>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={checkAllOpen}
        onOpenChange={onCheckAllOpenChange}
        title="检查全部机器"
        description="对所有在线机器做健康检查？"
        confirmText="开始检查"
        cancelText="取消"
        destructive
        loading={batchHealth.isPending}
        onConfirm={handleConfirmCheckAll}
        testId="machine-confirm-check-all"
      />

      <BatchResultDialog
        open={resultState.open}
        onOpenChange={(open) => setResultState((prev) => ({ ...prev, open }))}
        title={resultState.title}
        succeededCount={resultState.succeededCount}
        failedCount={resultState.failedCount}
        failures={resultState.failures}
      />
    </>
  );
}
