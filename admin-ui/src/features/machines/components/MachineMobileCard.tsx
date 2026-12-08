import { RelativeTime } from '@/components/shared/RelativeTime';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Checkbox } from '@/components/ui/checkbox';
import { machineStatusView } from '@/lib/status-labels';
import type { MachineAction, MachineItem } from '../types';
import { isCriticalUsage, isHighUsage } from '../utils';
import { MachineActionsCell } from './MachineActionsCell';
import { MachineUsageBar } from './MachineUsageBar';

export type MachineMobileCardProps = {
  machine: MachineItem;
  selected: boolean;
  isCheckingHealth: boolean;
  isMarkingOffline: boolean;
  onToggleSelect: (id: string, checked: boolean) => void;
  onDetail: (machine: MachineItem) => void;
  onEdit: (machine: MachineItem) => void;
  onHealthCheck: (machine: MachineItem) => void;
  onAction: (action: MachineAction, machine: MachineItem) => void;
};

function renderUsageBadge(value: number | null | undefined) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (isCriticalUsage(value)) return <StatusBadge tone="error">过高</StatusBadge>;
  if (isHighUsage(value)) return <StatusBadge tone="warning">偏高</StatusBadge>;
  return null;
}

function usageTone(value: number | null | undefined): 'default' | 'warning' | 'error' {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'default';
  if (isCriticalUsage(value)) return 'error';
  if (isHighUsage(value)) return 'warning';
  return 'default';
}

export function MachineMobileCard({
  machine,
  selected,
  isCheckingHealth,
  isMarkingOffline,
  onToggleSelect,
  onDetail,
  onEdit,
  onHealthCheck,
  onAction,
}: MachineMobileCardProps) {
  const view = machineStatusView(machine.status);

  return (
    <div className="space-y-2.5" onClick={() => onDetail(machine)}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center"
            onClick={(event) => event.stopPropagation()}
          >
            <Checkbox
              checked={selected}
              onCheckedChange={(value) => onToggleSelect(machine.id, value === true)}
              aria-label="选择此行"
            />
          </span>
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground" title={machine.id}>
              {machine.hostname}
            </p>
            <p className="font-mono text-xs text-muted-foreground">{machine.ip}</p>
          </div>
        </div>
        <StatusBadge tone={view.tone}>{view.label}</StatusBadge>
      </div>

      <div className="space-y-1.5 pl-1">
        <div className="flex items-center gap-2">
          <span className="w-10 shrink-0 text-xs text-muted-foreground">CPU</span>
          <MachineUsageBar value={machine.cpuUsage} tone={usageTone(machine.cpuUsage)}>
            {renderUsageBadge(machine.cpuUsage)}
          </MachineUsageBar>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-10 shrink-0 text-xs text-muted-foreground">内存</span>
          <MachineUsageBar value={machine.memoryUsage} tone={usageTone(machine.memoryUsage)}>
            {renderUsageBadge(machine.memoryUsage)}
          </MachineUsageBar>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-10 shrink-0 text-xs text-muted-foreground">磁盘</span>
          <MachineUsageBar value={machine.diskUsage} tone={usageTone(machine.diskUsage)}>
            {renderUsageBadge(machine.diskUsage)}
          </MachineUsageBar>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-1 text-xs text-muted-foreground tabular-nums">
        <span>
          会话 {machine.instanceCount} / {machine.maxInstances}
        </span>
        <span>·</span>
        <span>最后心跳 {machine.lastSeen ? <RelativeTime value={machine.lastSeen} /> : '从未连接'}</span>
      </div>

      <MachineActionsCell
        machine={machine}
        variant="card"
        isCheckingHealth={isCheckingHealth}
        isMarkingOffline={isMarkingOffline}
        onDetail={onDetail}
        onEdit={onEdit}
        onHealthCheck={onHealthCheck}
        onAction={onAction}
      />
    </div>
  );
}
