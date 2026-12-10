import type { ColumnDef } from '@tanstack/react-table';
import { Link, useSearchParams } from 'react-router-dom';
import { DataTable, type SortState } from '@/components/shared/DataTable';
import { DataTablePagination } from '@/components/shared/DataTablePagination';
import { RelativeTime } from '@/components/shared/RelativeTime';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { TableSkeleton } from '@/components/shared/TableSkeleton';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { formatDateTime, formatDuration, formatNumber, shortId } from '@/lib/format';
import { sessionStatusView } from '@/lib/status-labels';
import { SESSION_PAGE_SIZE_OPTIONS } from '../constants';
import type { SessionItem, SessionListMeta } from '../types';
import { getSessionLastActivity, getSessionMachineDisplay } from '../utils';
import { IconCopyButton } from './IconCopyButton';
import { SessionActionsCell } from './SessionActionsCell';
import { SessionMobileCard } from './SessionMobileCard';

export type SessionsTableProps = {
  items: SessionItem[];
  meta: SessionListMeta | undefined;
  page: number;
  pageSize: number;
  sort: SortState;
  onSortChange: (next: SortState) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  selectedIds: string[];
  onSelectedIdsChange: (ids: string[]) => void;
  isPending: boolean;
  isRefetching: boolean;
  isPageOverflow: boolean;
  error: Error | null;
  onRetry: () => void;
  hasFilter: boolean;
  hasUserFilter: boolean;
  onResetFilters: () => void;
  onOpenDetail: (session: SessionItem) => void;
  onRequestRelease: (session: SessionItem) => void;
  managerUrl: string | null | undefined;
};

export function SessionsTable({
  items,
  meta,
  page,
  pageSize,
  sort,
  onSortChange,
  onPageChange,
  onPageSizeChange,
  selectedIds,
  onSelectedIdsChange,
  isPending,
  isRefetching,
  isPageOverflow,
  error,
  onRetry,
  hasFilter,
  hasUserFilter,
  onResetFilters,
  onOpenDetail,
  onRequestRelease,
  managerUrl,
}: SessionsTableProps) {
  const [searchParams] = useSearchParams();

  const buildDetailHref = (sessionId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('session', sessionId);
    return `?${next.toString()}`;
  };

  const toggleMobileSelection = (id: string, checked: boolean) => {
    if (checked) {
      if (!selectedIds.includes(id)) onSelectedIdsChange([...selectedIds, id]);
    } else {
      onSelectedIdsChange(selectedIds.filter((item) => item !== id));
    }
  };

  const columns: ColumnDef<SessionItem, unknown>[] = [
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
      id: 'id',
      header: '会话 ID',
      accessorKey: 'id',
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex items-center gap-1">
          <Link
            to={buildDetailHref(row.original.id)}
            title={row.original.id}
            onClick={(event) => {
              event.stopPropagation();
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpenDetail(row.original);
            }}
            className="inline-flex min-h-6 items-center font-mono text-xs text-foreground hover:text-primary hover:underline"
          >
            {shortId(row.original.id)}
          </Link>
          <IconCopyButton value={row.original.id} label="复制会话 ID" />
        </div>
      ),
    },
    {
      id: 'user',
      header: '用户',
      accessorKey: 'username',
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex items-center gap-2" title={`ID ${row.original.user_id}`}>
          <UserAvatar username={row.original.username} size="sm" />
          <span className={row.original.username ? 'truncate' : 'truncate text-muted-foreground'}>
            {row.original.username || '已删除用户'}
          </span>
        </div>
      ),
    },
    {
      id: 'status',
      header: '状态',
      accessorKey: 'status',
      enableSorting: false,
      cell: ({ row }) => {
        const view = sessionStatusView(row.original.status);
        return (
          <div className="flex flex-wrap items-center gap-1">
            <StatusBadge tone={view.tone}>{view.label}</StatusBadge>
            {row.original.backendType === 'remote' ? (
              <StatusBadge tone="info" testId="session-cloud-badge">
                云端
              </StatusBadge>
            ) : null}
          </div>
        );
      },
    },
    {
      id: 'machine',
      header: '机器',
      accessorKey: 'machine_name',
      enableSorting: false,
      meta: { className: 'hidden xl:table-cell' },
      cell: ({ row }) => {
        const machine = getSessionMachineDisplay(row.original);
        return (
          <span title={machine.title} className={machine.muted ? 'text-muted-foreground' : 'font-mono text-xs'}>
            {machine.text}
          </span>
        );
      },
    },
    {
      id: 'duration',
      header: '时长',
      accessorKey: 'duration',
      enableSorting: true,
      sortDescFirst: true,
      meta: { className: 'hidden xl:table-cell' },
      cell: ({ row }) => (
        <span className="whitespace-nowrap tabular-nums">{formatDuration(row.original.duration)}</span>
      ),
    },
    {
      id: 'credits_used',
      header: '已用积分',
      accessorKey: 'credits_used',
      enableSorting: true,
      sortDescFirst: true,
      meta: { className: 'hidden xl:table-cell text-right' },
      cell: ({ row }) => (
        <span className="block text-right font-mono tabular-nums">{formatNumber(row.original.credits_used)}</span>
      ),
    },
    {
      id: 'updated_at',
      header: '最后活动',
      accessorFn: (row) => getSessionLastActivity(row),
      enableSorting: true,
      sortDescFirst: true,
      meta: { className: 'hidden xl:table-cell' },
      cell: ({ row }) => <RelativeTime value={getSessionLastActivity(row.original)} />,
    },
    {
      id: 'created_at',
      header: '创建时间',
      accessorKey: 'created_at',
      enableSorting: true,
      sortDescFirst: true,
      cell: ({ row }) => (
        <span className="whitespace-nowrap font-mono text-xs tabular-nums">
          {formatDateTime(row.original.created_at)}
        </span>
      ),
    },
    {
      id: 'actions',
      header: '操作',
      enableSorting: false,
      meta: { className: 'text-right' },
      cell: ({ row }) => (
        <SessionActionsCell
          session={row.original}
          managerUrl={managerUrl}
          onInspect={onOpenDetail}
          onRequestRelease={onRequestRelease}
        />
      ),
    },
  ];

  const emptyTitle = hasUserFilter ? '该用户在所选时间范围内没有会话' : hasFilter ? '没有符合条件的会话' : '还没有会话';
  const emptyDescription = hasFilter || hasUserFilter ? undefined : '用户创建浏览器会话后会显示在这里';
  const emptyAction =
    hasFilter || hasUserFilter ? (
      <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
        清除筛选
      </Button>
    ) : undefined;

  const tableTestId = isPending
    ? 'sessions-table-skeleton'
    : error
      ? 'sessions-table-error'
      : items.length === 0
        ? 'sessions-table-empty'
        : 'sessions-table';

  if (isPageOverflow) {
    return <TableSkeleton rows={5} testId="sessions-table-skeleton" />;
  }

  const showPagination = !isPending && !error && (meta?.total ?? 0) > 0;

  return (
    <div className="space-y-4">
      <DataTable
        columns={columns}
        data={items}
        getRowId={(row) => row.id}
        isPending={isPending}
        isRefetching={isRefetching}
        error={error}
        errorTitle="会话列表加载失败"
        onRetry={onRetry}
        emptyTitle={emptyTitle}
        emptyDescription={emptyDescription}
        emptyAction={emptyAction}
        sort={sort}
        onSortChange={onSortChange}
        selectedIds={selectedIds}
        onSelectedIdsChange={onSelectedIdsChange}
        onRowClick={onOpenDetail}
        testId={tableTestId}
        mobileCard={(row) => (
          <SessionMobileCard
            session={row}
            checked={selectedIds.includes(row.id)}
            onToggleChecked={toggleMobileSelection}
            managerUrl={managerUrl}
            onInspect={onOpenDetail}
            onRequestRelease={onRequestRelease}
          />
        )}
      />

      {showPagination && meta ? (
        <DataTablePagination
          page={page}
          pageSize={pageSize}
          total={meta.total}
          totalPages={meta.totalPages}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
          pageSizeOptions={[...SESSION_PAGE_SIZE_OPTIONS]}
          testId="session-pagination"
        />
      ) : null}
    </div>
  );
}
