import type { ColumnDef } from '@tanstack/react-table';
import { Database, Trash2 } from 'lucide-react';
import { type RefObject, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { DataTable, type SortState } from '@/components/shared/DataTable';
import { DataTablePagination } from '@/components/shared/DataTablePagination';
import { EmptyState } from '@/components/shared/EmptyState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { formatBytes, formatNumber } from '@/lib/format';
import { STORAGE_PAGE_SIZE_OPTIONS } from '../constants';
import type { StorageUserItem } from '../types';
import { StorageRowMore } from './StorageRowMore';
import { StorageUserMachines } from './StorageUserMachines';

export type StorageTableProps = {
  items: StorageUserItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  sort: SortState;
  selectedIds: string[];
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
  hasSearch: boolean;
  onSortChange: (next: SortState) => void;
  onSelectedIdsChange: (ids: string[]) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onRetry: () => void;
  onResetFilters: () => void;
  /** returnFocus 是窄视口「更多」触发按钮：对话框关闭后把焦点还给它的回焦目标（AC-storage-22） */
  onCleanupRow: (user: StorageUserItem, returnFocus?: HTMLElement | null) => void;
};

type RowHandlers = {
  onCleanupRow: (user: StorageUserItem, returnFocus?: HTMLElement | null) => void;
};

function createStorageColumns(handlersRef: RefObject<RowHandlers>): ColumnDef<StorageUserItem, unknown>[] {
  return [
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
      meta: { className: 'w-8 pl-2.5 pr-1 sm:w-10 sm:px-2' },
    },
    {
      id: 'username',
      header: '用户',
      accessorKey: 'username',
      enableSorting: true,
      sortDescFirst: false,
      meta: { className: 'min-w-0 px-1.5 sm:px-2 whitespace-normal' },
      cell: ({ row }) => {
        const user = row.original;
        const userHref = `/users?user=${user.userId}`;
        return (
          <div className="flex min-w-0 items-center gap-2">
            <Link to={userHref} tabIndex={-1} aria-label={user.username} className="shrink-0">
              <UserAvatar username={user.username} size="sm" />
            </Link>
            <div className="min-w-0">
              <Link to={userHref} className="block truncate font-medium text-info-text hover:underline">
                {user.username}
              </Link>
              <div className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
                <span className="font-mono">ID {user.userId}</span>
                <StorageUserMachines username={user.username} machines={user.machines} />
              </div>
            </div>
          </div>
        );
      },
    },
    {
      id: 'sessionsSize',
      header: '会话数据',
      accessorKey: 'sessionsSize',
      enableSorting: true,
      sortDescFirst: true,
      meta: { className: 'px-1.5 sm:px-2 text-right whitespace-nowrap' },
      cell: ({ row }) => (
        <span className="block text-right text-xs tabular-nums sm:text-sm">
          {formatBytes(row.original.sessionsSize)}
        </span>
      ),
    },
    {
      id: 'sharedSize',
      header: '共享数据',
      accessorKey: 'sharedSize',
      enableSorting: true,
      sortDescFirst: true,
      meta: { className: 'px-1.5 sm:px-2 text-right whitespace-nowrap' },
      cell: ({ row }) => (
        <span className="block text-right text-xs tabular-nums sm:text-sm">{formatBytes(row.original.sharedSize)}</span>
      ),
    },
    {
      id: 'totalSize',
      header: '合计',
      accessorKey: 'totalSize',
      enableSorting: true,
      sortDescFirst: true,
      meta: { className: 'hidden xl:table-cell text-right whitespace-nowrap' },
      cell: ({ row }) => (
        <span className="block text-right font-semibold tabular-nums">{formatBytes(row.original.totalSize)}</span>
      ),
    },
    {
      id: 'sessionsCount',
      header: '会话数',
      accessorKey: 'sessionsCount',
      enableSorting: false,
      meta: { className: 'hidden xl:table-cell text-right whitespace-nowrap' },
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">{formatNumber(row.original.sessionsCount)}</span>
      ),
    },
    {
      id: 'status',
      header: '状态',
      accessorKey: 'isOverLimit',
      enableSorting: false,
      meta: { className: 'hidden xl:table-cell whitespace-nowrap' },
      cell: ({ row }) => (
        <StatusBadge tone={row.original.isOverLimit ? 'error' : 'success'}>
          {row.original.isOverLimit ? '超限' : '正常'}
        </StatusBadge>
      ),
    },
    {
      id: 'actions',
      header: () => <span className="block text-right">操作</span>,
      enableSorting: false,
      meta: { className: 'hidden xl:table-cell w-24 text-right whitespace-nowrap' },
      cell: ({ row }) => (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 px-2 text-foreground"
          aria-label={`清理 ${row.original.username} 的存储`}
          data-testid="storage-row-cleanup"
          onClick={() => handlersRef.current.onCleanupRow(row.original)}
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          清理
        </Button>
      ),
    },
    {
      id: 'more',
      header: () => <span className="sr-only">更多</span>,
      enableSorting: false,
      meta: { className: 'xl:hidden w-9 px-1 text-right' },
      cell: ({ row }) => (
        <StorageRowMore
          user={row.original}
          onCleanup={(user, trigger) => handlersRef.current.onCleanupRow(user, trigger)}
        />
      ),
    },
  ];
}

export function StorageTable({
  items,
  total,
  page,
  pageSize,
  totalPages,
  sort,
  selectedIds,
  isPending,
  isRefetching,
  error,
  hasSearch,
  onSortChange,
  onSelectedIdsChange,
  onPageChange,
  onPageSizeChange,
  onRetry,
  onResetFilters,
  onCleanupRow,
}: StorageTableProps) {
  const handlersRef = useRef<RowHandlers>({ onCleanupRow });
  handlersRef.current = { onCleanupRow };
  const columns = useMemo(() => createStorageColumns(handlersRef), []);

  const containerTestId = isPending
    ? 'storage-table-skeleton'
    : error
      ? 'storage-table-error'
      : items.length === 0
        ? 'storage-table-empty'
        : 'storage-table';

  const showEmpty = !isPending && !error && items.length === 0;
  const showPagination = !isPending && !error && total > 0;

  return (
    <div className="space-y-4">
      <div data-testid={containerTestId}>
        {showEmpty ? (
          hasSearch ? (
            <EmptyState
              icon={Database}
              title="没有符合条件的用户"
              description="换一个关键字试试"
              action={
                <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
                  清除筛选
                </Button>
              }
            />
          ) : (
            <EmptyState icon={Database} title="还没有用户存储数据" />
          )
        ) : (
          <DataTable
            columns={columns}
            data={items}
            getRowId={(row) => String(row.userId)}
            isPending={isPending}
            isRefetching={isRefetching}
            error={error}
            errorTitle="用户存储加载失败"
            onRetry={onRetry}
            emptyTitle={hasSearch ? '没有符合条件的用户' : '还没有用户存储数据'}
            sort={sort}
            onSortChange={onSortChange}
            selectedIds={selectedIds}
            onSelectedIdsChange={onSelectedIdsChange}
          />
        )}
      </div>

      {showPagination ? (
        <DataTablePagination
          page={page}
          pageSize={pageSize}
          total={total}
          totalPages={totalPages}
          pageSizeOptions={[...STORAGE_PAGE_SIZE_OPTIONS]}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
        />
      ) : null}
    </div>
  );
}
