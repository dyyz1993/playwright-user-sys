import { Cpu, HardDrive, Layers, MemoryStick } from 'lucide-react';
import { StatusBadge } from '@/components/shared/StatusBadge';
import type { MachineDetail } from '../types';
import { isCriticalUsage, isHighUsage, isInstanceUsageWarning, usagePercent } from '../utils';
import { MachineUsageBar } from './MachineUsageBar';

export type MachineMetricsSectionProps = {
  machine: Pick<MachineDetail, 'cpuUsage' | 'memoryUsage' | 'diskUsage' | 'instanceCount' | 'maxInstances'>;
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

export function MachineMetricsSection({ machine }: MachineMetricsSectionProps) {
  const instancePct = usagePercent(machine.instanceCount, machine.maxInstances);
  const instanceWarning = isInstanceUsageWarning(machine.instanceCount, machine.maxInstances);

  return (
    <section className="space-y-2.5 border-t pt-4">
      <h3 className="text-sm font-medium text-foreground">当前指标</h3>
      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <span className="flex w-16 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <Cpu aria-hidden className="h-4 w-4" />
            CPU
          </span>
          <MachineUsageBar value={machine.cpuUsage} tone={usageTone(machine.cpuUsage)}>
            {renderUsageBadge(machine.cpuUsage)}
          </MachineUsageBar>
        </div>
        <div className="flex items-center gap-3">
          <span className="flex w-16 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <MemoryStick aria-hidden className="h-4 w-4" />
            内存
          </span>
          <MachineUsageBar value={machine.memoryUsage} tone={usageTone(machine.memoryUsage)}>
            {renderUsageBadge(machine.memoryUsage)}
          </MachineUsageBar>
        </div>
        <div className="flex items-center gap-3">
          <span className="flex w-16 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <HardDrive aria-hidden className="h-4 w-4" />
            磁盘
          </span>
          <MachineUsageBar value={machine.diskUsage} tone={usageTone(machine.diskUsage)}>
            {renderUsageBadge(machine.diskUsage)}
          </MachineUsageBar>
        </div>
        <div className="flex items-center gap-3">
          <span className="flex w-16 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <Layers aria-hidden className="h-4 w-4" />
            实例
          </span>
          <MachineUsageBar
            value={instancePct}
            labelText={`${machine.instanceCount} / ${machine.maxInstances}`}
            showBar={machine.maxInstances > 0}
            tone={instanceWarning ? 'warning' : 'default'}
            trailing={machine.maxInstances > 0 ? `使用率 ${instancePct}%` : undefined}
          >
            {instanceWarning ? <StatusBadge tone="warning">偏高</StatusBadge> : null}
          </MachineUsageBar>
        </div>
      </div>
    </section>
  );
}
