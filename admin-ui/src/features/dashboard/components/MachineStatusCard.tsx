import { HeartPulse, LoaderCircle, RotateCw } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { RelativeTime } from '@/components/shared/RelativeTime';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatPercent } from '@/lib/format';
import { machineStatusView } from '@/lib/status-labels';
import { cn } from '@/lib/utils';
import type { DashboardMachine } from '../types';
import { getUsageLevel } from '../utils';

export type MachineStatusCardProps = {
  machine: DashboardMachine;
  isChecking: boolean;
  onOpenDetail: (machineId: string) => void;
  onHealthCheck: (machine: DashboardMachine) => void;
  onRequestRestart: (machine: DashboardMachine, triggerEl: HTMLButtonElement) => void;
};

function statusDotClass(status: DashboardMachine['status']): string {
  if (status === 'online') return 'bg-success';
  if (status === 'busy') return 'bg-warning';
  return 'bg-muted-foreground';
}

function MetricRow({ label, value, offline }: { label: string; value: number; offline: boolean }) {
  const clamped = Math.min(100, Math.max(0, value));
  const isCritical = !offline && getUsageLevel(value) === 'critical';

  return (
    <div className="flex items-center gap-3 text-xs">
      <span className="w-8 shrink-0 text-muted-foreground">{label}</span>
      {offline ? (
        <span className="ml-auto text-muted-foreground">—</span>
      ) : (
        <>
          <Progress value={clamped} aria-label={`${label} 使用率`} className="h-1.5 flex-1" />
          <span
            className={cn(
              'w-9 shrink-0 text-right tabular-nums',
              isCritical ? 'font-medium text-destructive' : 'text-foreground'
            )}
          >
            {formatPercent(value)}
          </span>
        </>
      )}
    </div>
  );
}

export function MachineStatusCard({
  machine,
  isChecking,
  onOpenDetail,
  onHealthCheck,
  onRequestRestart,
}: MachineStatusCardProps) {
  const view = machineStatusView(machine.status);
  const isOffline = machine.status === 'offline';
  const detailPath = `/machines?machine=${encodeURIComponent(machine.id)}`;
  const sessionLimitText = machine.maxInstances === 0 ? '无上限' : String(machine.maxInstances);

  const handleCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpenDetail(machine.id);
    }
  };

  const restartButton = (
    <Button
      type="button"
      variant="outline"
      size="xs"
      data-testid="machine-restart"
      data-machine-id={machine.id}
      aria-label={`重启 ${machine.hostname}`}
      disabled={isOffline || isChecking}
      onClick={(event) => onRequestRestart(machine, event.currentTarget)}
    >
      <RotateCw aria-hidden className="h-3.5 w-3.5" />
      重启
    </Button>
  );

  return (
    <div
      data-testid="machine-card"
      data-machine-id={machine.id}
      tabIndex={0}
      onClick={() => onOpenDetail(machine.id)}
      onKeyDown={handleCardKeyDown}
      className="cursor-pointer space-y-2.5 px-4 py-3.5 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-md:rounded-xl max-md:border max-md:bg-card max-md:shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={cn('inline-block h-2 w-2 shrink-0 rounded-full', statusDotClass(machine.status))}
            />
            <Link
              to={detailPath}
              title={machine.hostname}
              onClick={(event) => event.stopPropagation()}
              className="inline-flex min-h-6 min-w-0 items-center truncate text-sm font-semibold text-foreground hover:text-primary hover:underline"
            >
              {machine.hostname}
            </Link>
          </div>
          <p className="truncate pl-4 font-mono text-xs text-muted-foreground">{machine.ip}</p>
        </div>
        <StatusBadge tone={view.tone}>{view.label}</StatusBadge>
      </div>

      <div className="space-y-1.5">
        <MetricRow label="CPU" value={machine.cpuUsage} offline={isOffline} />
        <MetricRow label="内存" value={machine.memoryUsage} offline={isOffline} />
        <MetricRow label="磁盘" value={machine.diskUsage} offline={isOffline} />
      </div>

      <div className="flex flex-wrap items-end justify-between gap-2 pt-1">
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <p className="tabular-nums">{`会话 ${machine.activeSessions} / ${sessionLimitText}`}</p>
          {isOffline ? (
            <p>
              {machine.lastSeen ? (
                <>
                  最后在线 <RelativeTime value={machine.lastSeen} />
                </>
              ) : (
                '最后在线时间未知'
              )}
            </p>
          ) : null}
        </div>

        <div
          className="flex shrink-0 items-center gap-1.5"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="machine-health-check"
            data-machine-id={machine.id}
            aria-label={`健康检查 ${machine.hostname}`}
            disabled={isChecking}
            onClick={() => onHealthCheck(machine)}
          >
            {isChecking ? (
              <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <HeartPulse aria-hidden className="h-3.5 w-3.5" />
            )}
            健康检查
          </Button>

          {isOffline ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">{restartButton}</span>
              </TooltipTrigger>
              <TooltipContent>机器离线，无法重启</TooltipContent>
            </Tooltip>
          ) : (
            restartButton
          )}
        </div>
      </div>
    </div>
  );
}
