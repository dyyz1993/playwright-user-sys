import type { ColumnDef } from '@tanstack/react-table';
import { CloudIcon } from 'lucide-react';
import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { DataTable, type SortState } from '@/components/shared/DataTable';
import { DataTablePagination } from '@/components/shared/DataTablePagination';
import { EmptyState } from '@/components/shared/EmptyState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { formatDateTime, formatNumber, shortId } from '@/lib/format';
import { machineTierView } from '@/lib/status-labels';
import { CLOUD_PAGE_SIZE_OPTIONS } from '../constants';
import type { CloudUsageItem } from '../types';
import { endReasonLabel, formatCloudDuration, formatCloudMoney, formatRunningDuration, placementLabel } from '../utils';

export type CloudUsageTableProps = {
  items: CloudUsageItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  currency: string;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
  hasFilters: boolean;
  onRetry: () => void;
  onResetFilters: () => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onRowClick: (item: CloudUsageItem) => void;
};

function tierBadge(tier: CloudUsageItem['schedulingTier']) {
  const view = machineTierView(tier);
  return <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;
}

function reasonBadge(reason: string | null) {
  if (!reason) return <span className="text-muted-foreground">在跑</span>;
  return <StatusBadge tone="neutral">{endReasonLabel(reason)}</StatusBadge>;
}

function durationText(item: CloudUsageItem): string {
  return item.endedAt === null
    ? formatRunningDuration(item.durationSeconds)
    : formatCloudDuration(item.durationSeconds);
}

function createUsageColumns(currency: string): ColumnDef<CloudUsageItem, unknown>[] {
  return [
    {
      id: 'startedAt',
      header: '开始时间',
      accessorKey: 'startedAt',
      enableSorting: false,
      meta: { className: 'whitespace-nowrap' },
      cell: ({ row }) => (
        <span className="text-xs tabular-nums sm:text-sm">{formatDateTime(row.original.startedAt)}</span>
      ),
    },
    {
      id: 'username',
      header: '账号',
      accessorKey: 'username',
      enableSorting: false,
      meta: { className: 'min-w-0 max-w-36 truncate' },
      cell: ({ row }) => (
        <span className="block truncate">{row.original.username ?? `用户 ${row.original.userId}`}</span>
      ),
    },
    {
      id: 'provider',
      header: 'Provider',
      accessorKey: 'provider',
      enableSorting: false,
      meta: { className: 'hidden md:table-cell min-w-0' },
      cell: ({ row }) => (
        <span className="block truncate">
          {row.original.provider}
          <span className="ml-1 text-xs text-muted-foreground">{row.original.providerKind}</span>
        </span>
      ),
    },
    {
      id: 'schedulingTier',
      header: '档位',
      accessorKey: 'schedulingTier',
      enableSorting: false,
      meta: { className: 'whitespace-nowrap' },
      cell: ({ row }) => tierBadge(row.original.schedulingTier),
    },
    {
      id: 'durationSeconds',
      header: '时长',
      accessorKey: 'durationSeconds',
      enableSorting: false,
      meta: { className: 'whitespace-nowrap tabular-nums' },
      cell: ({ row }) => <span className="block tabular-nums">{durationText(row.original)}</span>,
    },
    {
      id: 'billableSeconds',
      header: '计费秒',
      accessorKey: 'billableSeconds',
      enableSorting: false,
      meta: { className: 'hidden md:table-cell text-right whitespace-nowrap tabular-nums' },
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">{formatNumber(row.original.billableSeconds)}</span>
      ),
    },
    {
      id: 'chargedCost',
      header: '实付估算',
      accessorKey: 'chargedCost',
      enableSorting: false,
      meta: { className: 'hidden lg:table-cell text-right whitespace-nowrap tabular-nums' },
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">{formatCloudMoney(row.original.chargedCost, currency)}</span>
      ),
    },
    {
      id: 'endReason',
      header: '结束原因',
      accessorKey: 'endReason',
      enableSorting: false,
      meta: { className: 'whitespace-nowrap' },
      cell: ({ row }) => reasonBadge(row.original.endReason),
    },
  ];
}

/** ⑥ 流水表：服务端分页（按开始时间倒序），点行打开明细抽屉；手机上是卡片列表 */
export function CloudUsageTable({
  items,
  total,
  page,
  pageSize,
  totalPages,
  currency,
  isPending,
  isRefetching,
  error,
  hasFilters,
  onRetry,
  onResetFilters,
  onPageChange,
  onPageSizeChange,
  onRowClick,
}: CloudUsageTableProps) {
  const columns = useMemo(() => createUsageColumns(currency), [currency]);
  const noSort: SortState = null;

  const containerTestId = isPending
    ? 'cloud-usage-skeleton'
    : error
      ? 'cloud-usage-error'
      : items.length === 0
        ? 'cloud-usage-empty'
        : 'cloud-usage-table';

  const showEmpty = !isPending && !error && items.length === 0;

  return (
    <div className="space-y-3">
      <div data-testid={containerTestId}>
        {showEmpty ? (
          hasFilters ? (
            <EmptyState
              icon={CloudIcon}
              title="没有符合条件的云端流水"
              description="换一个筛选条件试试"
              action={
                <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
                  清除筛选
                </Button>
              }
            />
          ) : (
            <EmptyState icon={CloudIcon} title="区间内没有云端流水" />
          )
        ) : (
          <DataTable
            columns={columns}
            data={items}
            getRowId={(row) => String(row.id)}
            isPending={isPending}
            isRefetching={isRefetching}
            error={error}
            errorTitle="云端流水加载失败"
            onRetry={onRetry}
            emptyTitle="区间内没有云端流水"
            sort={noSort}
            onSortChange={() => {}}
            selectedIds={[]}
            onSelectedIdsChange={() => {}}
            onRowClick={(row) => onRowClick(row)}
            mobileCard={(row) => (
              <button
                type="button"
                className="w-full space-y-1 px-3 py-2.5 text-left"
                aria-label={`打开流水 ${row.sessionId} 的详情`}
                onClick={() => onRowClick(row)}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{row.username ?? `用户 ${row.userId}`}</span>
                  {reasonBadge(row.endReason)}
                </div>
                <div className="text-xs text-muted-foreground">
                  {formatDateTime(row.startedAt)} · {tierBadge(row.schedulingTier)} · {placementLabel(row.placement)}
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {row.provider} · {durationText(row)}
                  </span>
                  <span className="tabular-nums">{formatCloudMoney(row.chargedCost, currency)}</span>
                </div>
                <div className="font-mono text-xs text-muted-foreground">{shortId(row.sessionId)}</div>
              </button>
            )}
          />
        )}
      </div>
      {!isPending && !error && total > 0 ? (
        <DataTablePagination
          page={page}
          pageSize={pageSize}
          total={total}
          totalPages={totalPages}
          pageSizeOptions={[...CLOUD_PAGE_SIZE_OPTIONS]}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
        />
      ) : null}
    </div>
  );
}
