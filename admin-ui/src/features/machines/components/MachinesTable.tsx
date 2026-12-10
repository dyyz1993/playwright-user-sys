import type { ColumnDef } from '@tanstack/react-table';
import type { ReactNode } from 'react';
import { DataTable, type SortState } from '@/components/shared/DataTable';
import { RelativeTime } from '@/components/shared/RelativeTime';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Checkbox } from '@/components/ui/checkbox';
import { machineBackendView, machineStatusView, machineTierView } from '@/lib/status-labels';
import type { MachineAction, MachineItem } from '../types';
import { isCriticalUsage, isHighUsage, isInstanceUsageWarning, usagePercent } from '../utils';
import { MachineActionsCell } from './MachineActionsCell';
import { MachineMobileCard } from './MachineMobileCard';
import { MachineUsageBar } from './MachineUsageBar';

export type MachinesTableProps = {
  data: MachineItem[];
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
  onRetry: () => void;
  emptyTitle: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  sort: SortState;
  onSortChange: (next: SortState) => void;
  selectedIds: string[];
  onSelectedIdsChange: (ids: string[]) => void;
  checkingHealthId: string | null;
  markingOfflineId: string | null;
  onRowClick: (machine: MachineItem) => void;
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

export function MachinesTable({
  data,
  isPending,
  isRefetching,
  error,
  onRetry,
  emptyTitle,
  emptyDescription,
  emptyAction,
  sort,
  onSortChange,
  selectedIds,
  onSelectedIdsChange,
  checkingHealthId,
  markingOfflineId,
  onRowClick,
  onEdit,
  onHealthCheck,
  onAction,
}: MachinesTableProps) {
  const columns: ColumnDef<MachineItem, unknown>[] = [
    {
      id: 'select',
      header: ({ table }) => (
        <Checkbox
          checked={
            table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? 'indeterminate' : false
          }
          onCheckedChange={(value) => table.toggleAllPageRowsSelected(value === true)}
          aria-label="全选当前页"
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(value === true)}
          onClick={(event) => event.stopPropagation()}
          aria-label="选择此行"
        />
      ),
      enableSorting: false,
      meta: { className: 'w-10' },
    },
    {
      id: 'hostname',
      header: '主机名',
      accessorKey: 'hostname',
      cell: ({ row }) => (
        <span className="font-medium text-foreground" title={row.original.id}>
          {row.original.hostname}
        </span>
      ),
    },
    {
      id: 'ip',
      header: 'IP',
      accessorKey: 'ip',
      enableSorting: false,
      cell: ({ row }) => <span className="font-mono text-sm text-foreground">{row.original.ip}</span>,
    },
    {
      id: 'status',
      header: '状态',
      accessorKey: 'status',
      enableSorting: false,
      cell: ({ row }) => {
        const view = machineStatusView(row.original.status);
        return <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;
      },
    },
    {
      id: 'backend',
      header: '类型 / 档位',
      enableSorting: false,
      cell: ({ row }) => {
        const backendView = machineBackendView(row.original.backendType);
        const tierView = machineTierView(row.original.schedulingTier);
        return (
          <div className="flex flex-wrap items-center gap-1">
            <StatusBadge tone={backendView.tone}>{backendView.label}</StatusBadge>
            <StatusBadge tone={tierView.tone}>{tierView.label}</StatusBadge>
          </div>
        );
      },
    },
    {
      id: 'cpuUsage',
      header: 'CPU',
      accessorKey: 'cpuUsage',
      enableSorting: false,
      cell: ({ row }) => (
        <MachineUsageBar value={row.original.cpuUsage} compact tone={usageTone(row.original.cpuUsage)}>
          {renderUsageBadge(row.original.cpuUsage)}
        </MachineUsageBar>
      ),
    },
    {
      id: 'memoryUsage',
      header: '内存',
      accessorKey: 'memoryUsage',
      enableSorting: false,
      cell: ({ row }) => (
        <MachineUsageBar value={row.original.memoryUsage} compact tone={usageTone(row.original.memoryUsage)}>
          {renderUsageBadge(row.original.memoryUsage)}
        </MachineUsageBar>
      ),
    },
    {
      id: 'diskUsage',
      header: '磁盘',
      accessorKey: 'diskUsage',
      enableSorting: false,
      cell: ({ row }) => (
        <MachineUsageBar value={row.original.diskUsage} compact tone={usageTone(row.original.diskUsage)}>
          {renderUsageBadge(row.original.diskUsage)}
        </MachineUsageBar>
      ),
    },
    {
      id: 'instanceCount',
      header: '会话 / 上限',
      accessorKey: 'instanceCount',
      sortDescFirst: true,
      cell: ({ row }) => {
        const { instanceCount, maxInstances } = row.original;
        const pct = usagePercent(instanceCount, maxInstances);
        const warning = isInstanceUsageWarning(instanceCount, maxInstances);
        return (
          <MachineUsageBar
            value={pct}
            labelText={`${instanceCount} / ${maxInstances}`}
            compact
            showBar={maxInstances > 0}
            tone={warning ? 'warning' : 'default'}
          >
            {warning ? <StatusBadge tone="warning">偏高</StatusBadge> : null}
          </MachineUsageBar>
        );
      },
    },
    {
      id: 'lastSeen',
      header: '最后心跳',
      accessorKey: 'lastSeen',
      sortDescFirst: true,
      cell: ({ row }) =>
        row.original.lastSeen ? (
          <span className="text-sm text-muted-foreground">
            <RelativeTime value={row.original.lastSeen} />
          </span>
        ) : (
          <span className="text-sm text-muted-foreground">从未连接</span>
        ),
    },
    {
      id: 'actions',
      header: '操作',
      enableSorting: false,
      meta: { className: 'text-right' },
      cell: ({ row }) => (
        <MachineActionsCell
          machine={row.original}
          isCheckingHealth={checkingHealthId === row.original.id}
          isMarkingOffline={markingOfflineId === row.original.id}
          onDetail={onRowClick}
          onEdit={onEdit}
          onHealthCheck={onHealthCheck}
          onAction={onAction}
        />
      ),
    },
  ];

  const toggleCardSelection = (id: string, checked: boolean) => {
    if (checked) {
      if (!selectedIds.includes(id)) onSelectedIdsChange([...selectedIds, id]);
      return;
    }
    onSelectedIdsChange(selectedIds.filter((item) => item !== id));
  };

  const stateTestId = isPending
    ? 'machines-table-skeleton'
    : error
      ? 'machines-table-error'
      : data.length === 0
        ? 'machines-table-empty'
        : undefined;

  return (
    <div data-testid="machines-table" className="min-w-0">
      <DataTable
        columns={columns}
        data={data}
        getRowId={(row) => row.id}
        isPending={isPending}
        isRefetching={isRefetching}
        error={error}
        errorTitle="机器列表加载失败"
        onRetry={onRetry}
        emptyTitle={emptyTitle}
        emptyDescription={emptyDescription}
        emptyAction={emptyAction}
        sort={sort}
        onSortChange={onSortChange}
        selectedIds={selectedIds}
        onSelectedIdsChange={onSelectedIdsChange}
        onRowClick={onRowClick}
        testId={stateTestId}
        mobileCard={(machine) => (
          <MachineMobileCard
            machine={machine}
            selected={selectedIds.includes(machine.id)}
            isCheckingHealth={checkingHealthId === machine.id}
            isMarkingOffline={markingOfflineId === machine.id}
            onToggleSelect={toggleCardSelection}
            onDetail={onRowClick}
            onEdit={onEdit}
            onHealthCheck={onHealthCheck}
            onAction={onAction}
          />
        )}
      />
    </div>
  );
}
