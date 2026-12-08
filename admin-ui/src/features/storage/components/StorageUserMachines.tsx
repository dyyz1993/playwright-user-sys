import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatBytes } from '@/lib/format';
import type { StorageUserMachine } from '../types';
import { buildMachineDistribution } from '../utils';

export type StorageUserMachinesProps = {
  username: string;
  machines?: StorageUserMachine[];
};

export function StorageUserMachines({ username, machines }: StorageUserMachinesProps) {
  const [open, setOpen] = useState(false);
  const distribution = buildMachineDistribution(machines);

  if (!distribution) return null;

  if (distribution.kind === 'single') {
    const { machine } = distribution;
    return (
      <>
        <span aria-hidden="true" className="text-muted-foreground">
          ·
        </span>
        <Link
          to={`/machines?machine=${encodeURIComponent(machine.machineId)}`}
          data-testid="storage-user-machines"
          className="inline-flex min-h-6 -my-0.5 items-center py-0.5 font-mono text-xs text-info-text hover:underline"
        >
          {machine.machineName}
        </Link>
      </>
    );
  }

  return (
    <>
      <span aria-hidden="true" className="text-muted-foreground">
        ·
      </span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid="storage-user-machines"
            aria-label={`${username} 的机器分布：${distribution.count} 台机器`}
            className="inline-flex min-h-6 -my-0.5 items-center py-0.5 text-xs text-info-text hover:underline"
          >
            {distribution.count} 台机器
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-3" data-testid="storage-machines-popover">
          <p className="mb-2 text-xs font-medium text-muted-foreground">各机器的占用</p>
          <ul className="space-y-2.5">
            {distribution.machines.map((machine) => (
              <li key={machine.machineId} className="space-y-0.5">
                <Link
                  to={`/machines?machine=${encodeURIComponent(machine.machineId)}`}
                  onClick={() => setOpen(false)}
                  className="block truncate font-mono text-xs font-medium text-info-text hover:underline"
                >
                  {machine.machineName}
                </Link>
                <p className="text-xs text-muted-foreground tabular-nums">
                  会话数据 {formatBytes(machine.sessionsSize)} · 共享数据 {formatBytes(machine.sharedSize)}
                </p>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </>
  );
}
