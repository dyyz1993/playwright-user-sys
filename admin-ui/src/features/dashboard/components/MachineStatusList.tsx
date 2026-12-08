import { ChevronRight, LoaderCircle, Server } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import { useMachineHealthCheck, useRestartMachine } from '../api';
import type { DashboardMachine } from '../types';
import { MachineStatusCard } from './MachineStatusCard';

export type MachineStatusListProps = {
  machines: DashboardMachine[];
  isPending: boolean;
  isRefetching?: boolean;
  error: Error | null;
  onRetry: () => void;
};

const SKELETON_ITEMS = [0, 1, 2] as const;

export function MachineStatusList({
  machines,
  isPending,
  isRefetching = false,
  error,
  onRetry,
}: MachineStatusListProps) {
  const navigate = useNavigate();
  const showSkeleton = useDelayedPending(isPending);
  const healthCheckMutation = useMachineHealthCheck();
  const restartMutation = useRestartMachine();

  const [checkingIds, setCheckingIds] = useState<string[]>([]);
  const [restartTarget, setRestartTarget] = useState<DashboardMachine | null>(null);
  const restartTriggerRef = useRef<HTMLButtonElement | null>(null);

  const openMachineDetail = (machineId: string) => {
    navigate(`/machines?machine=${encodeURIComponent(machineId)}`);
  };

  const handleHealthCheck = async (machine: DashboardMachine) => {
    setCheckingIds((prev) => (prev.includes(machine.id) ? prev : [...prev, machine.id]));
    try {
      const result = await healthCheckMutation.mutateAsync(machine.id);
      if (result.status === 'healthy') {
        const suffix = result.responseTime !== undefined ? `，响应 ${result.responseTime} 毫秒` : '';
        toast.success(`「${machine.hostname}」健康检查通过${suffix}`);
      } else {
        const suffix = result.error ? `：${result.error}` : '';
        toast.warning(`「${machine.hostname}」健康检查未通过${suffix}`);
      }
    } catch (err) {
      toast.error(toApiError(undefined, err).message);
    } finally {
      setCheckingIds((prev) => prev.filter((id) => id !== machine.id));
    }
  };

  const closeRestartDialog = () => {
    setRestartTarget(null);
    window.setTimeout(() => {
      restartTriggerRef.current?.focus();
    }, 0);
  };

  const handleConfirmRestart = async () => {
    if (!restartTarget) return;
    const target = restartTarget;
    try {
      await restartMutation.mutateAsync(target.id);
      closeRestartDialog();
      toast.success(`已向「${target.hostname}」发送重启命令`);
    } catch (err) {
      closeRestartDialog();
      toast.error(toApiError(undefined, err).message);
    }
  };

  const renderContent = () => {
    if (isPending) {
      if (!showSkeleton) return <div className="min-h-[240px]" aria-busy="true" />;
      return (
        <div
          data-testid="dashboard-machines-skeleton"
          aria-busy="true"
          aria-label="加载中"
          className="space-y-3 px-4 pb-4"
        >
          {SKELETON_ITEMS.map((idx) => (
            <div key={idx} className="space-y-2.5 rounded-lg border p-3">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-2.5 w-full" />
              <Skeleton className="h-2.5 w-full" />
            </div>
          ))}
        </div>
      );
    }

    if (error) {
      return (
        <div className="px-4 pb-4">
          <ErrorState
            testId="dashboard-machines-error"
            title="机器状态加载失败"
            message={error.message}
            onRetry={onRetry}
          />
        </div>
      );
    }

    if (machines.length === 0) {
      return (
        <div className="px-4 pb-4">
          <EmptyState
            testId="dashboard-machines-empty"
            icon={Server}
            title="暂无机器"
            description="接入机器服务后会显示在这里"
          />
        </div>
      );
    }

    return (
      <div
        data-testid="dashboard-machines"
        aria-busy={isRefetching || undefined}
        className="max-h-[560px] divide-y overflow-y-auto max-md:max-h-none max-md:space-y-3 max-md:divide-y-0"
      >
        {machines.map((machine) => (
          <MachineStatusCard
            key={machine.id}
            machine={machine}
            isChecking={checkingIds.includes(machine.id)}
            onOpenDetail={openMachineDetail}
            onHealthCheck={(item) => void handleHealthCheck(item)}
            onRequestRestart={(item, triggerEl) => {
              restartTriggerRef.current = triggerEl;
              setRestartTarget(item);
            }}
          />
        ))}
      </div>
    );
  };

  return (
    <>
      <Card className="min-w-0 gap-0 py-4 max-md:border-0 max-md:bg-transparent max-md:py-0 max-md:shadow-none">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 px-4 pb-3 max-md:px-0">
          <div className="flex items-center gap-2">
            <CardTitle className="text-base font-semibold">机器状态</CardTitle>
            {isRefetching && !isPending ? (
              <LoaderCircle aria-label="刷新中" className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
            ) : null}
          </div>
          <Link
            to="/machines"
            data-testid="dashboard-machines-all"
            className="inline-flex min-h-6 items-center gap-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            查看全部
            <ChevronRight aria-hidden className="h-3.5 w-3.5" />
          </Link>
        </CardHeader>
        <CardContent className="p-0">{renderContent()}</CardContent>
      </Card>

      <ConfirmDialog
        open={restartTarget !== null}
        onOpenChange={(next) => {
          if (!next) closeRestartDialog();
        }}
        title={restartTarget ? `重启机器「${restartTarget.hostname}」？` : ''}
        description="重启后这台机器上的浏览器实例会全部关闭，正在进行的会话会被中断。重启期间这台机器在后台里显示为「离线」，重新连接后恢复为「在线」。"
        cancelText="取消"
        confirmText="重启"
        destructive
        loading={restartMutation.isPending}
        onConfirm={handleConfirmRestart}
        testId="restart-confirm"
      />
    </>
  );
}
