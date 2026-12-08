import type { ColumnDef } from '@tanstack/react-table';
import { Plus, SearchX, Users } from 'lucide-react';
import { type RefObject, useMemo, useRef } from 'react';
import { DataTable, type SortState } from '@/components/shared/DataTable';
import { DataTablePagination } from '@/components/shared/DataTablePagination';
import { EmptyState } from '@/components/shared/EmptyState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { TooltipProvider } from '@/components/ui/tooltip';
import { formatDateTime, formatNumber } from '@/lib/format';
import { roleView, userStatusView } from '@/lib/status-labels';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import { USER_PAGE_SIZE_OPTIONS } from '../constants';
import type { UserListItem } from '../types';
import { UserMobileCard } from './UserMobileCard';
import { UserRowActions } from './UserRowActions';

export type UsersTableProps = {
  items: UserListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
  hasActiveFilters: boolean;
  sort: SortState;
  selectedIds: string[];
  onSortChange: (next: SortState) => void;
  onSelectedIdsChange: (ids: string[]) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onRetry: () => void;
  onCreateUser: () => void;
  onResetFilters: () => void;
  onRowClick: (user: UserListItem) => void;
  onRecharge: (user: UserListItem) => void;
  onEdit: (user: UserListItem) => void;
  onDelete: (user: UserListItem) => void;
};

type RowActionHandlers = {
  onRecharge: (user: UserListItem) => void;
  onEdit: (user: UserListItem) => void;
  onDelete: (user: UserListItem) => void;
};

function createUserColumns(handlersRef: RefObject<RowActionHandlers>): ColumnDef<UserListItem, unknown>[] {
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
      meta: { className: 'w-10' },
    },
    {
      id: 'username',
      header: '用户',
      accessorKey: 'username',
      sortDescFirst: true,
      cell: ({ row }) => (
        <div className="flex min-w-0 items-center gap-2">
          <UserAvatar username={row.original.username} size="sm" />
          <span className="max-w-[160px] truncate font-medium text-foreground">{row.original.username}</span>
        </div>
      ),
    },
    {
      id: 'email',
      header: '邮箱',
      accessorKey: 'email',
      sortDescFirst: true,
      cell: ({ row }) => (
        <span className="block max-w-[140px] truncate text-muted-foreground min-[840px]:max-w-[220px]">
          {row.original.email ?? '—'}
        </span>
      ),
    },
    {
      id: 'role',
      header: '角色',
      accessorKey: 'role',
      enableSorting: false,
      cell: ({ row }) => {
        const view = roleView(row.original.role);
        return <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;
      },
    },
    {
      id: 'status',
      header: '状态',
      accessorKey: 'status',
      enableSorting: false,
      meta: { className: 'hidden min-[920px]:table-cell' },
      cell: ({ row }) => {
        const view = userStatusView(row.original.status);
        return <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;
      },
    },
    {
      id: 'credits',
      header: '积分',
      accessorKey: 'credits',
      sortDescFirst: true,
      meta: { align: 'right', className: 'text-right' },
      cell: ({ row }) => (
        <span className="block text-right font-mono tabular-nums">{formatNumber(row.original.credits)}</span>
      ),
    },
    {
      id: 'created_at',
      header: '创建时间',
      accessorKey: 'created_at',
      sortDescFirst: true,
      meta: { className: 'hidden min-[1100px]:table-cell whitespace-nowrap' },
      cell: ({ row }) => (
        <span className="text-muted-foreground tabular-nums">{formatDateTime(row.original.created_at)}</span>
      ),
    },
    {
      id: 'actions',
      header: () => <span className="block text-right">操作</span>,
      enableSorting: false,
      meta: { align: 'right', className: 'w-[148px] text-right whitespace-nowrap' },
      cell: ({ row }) => (
        <UserRowActions
          user={row.original}
          onRecharge={(user) => handlersRef.current.onRecharge(user)}
          onEdit={(user) => handlersRef.current.onEdit(user)}
          onDelete={(user) => handlersRef.current.onDelete(user)}
        />
      ),
    },
  ];
}

export function UsersTable({
  items,
  total,
  page,
  pageSize,
  totalPages,
  isPending,
  isRefetching,
  error,
  hasActiveFilters,
  sort,
  selectedIds,
  onSortChange,
  onSelectedIdsChange,
  onPageChange,
  onPageSizeChange,
  onRetry,
  onCreateUser,
  onResetFilters,
  onRowClick,
  onRecharge,
  onEdit,
  onDelete,
}: UsersTableProps) {
  const showSkeleton = useDelayedPending(isPending);
  const handlersRef = useRef<RowActionHandlers>({ onRecharge, onEdit, onDelete });
  handlersRef.current = { onRecharge, onEdit, onDelete };
  // TanStack Table 的 flexRender 会将列 cell 渲染为独立组件类型，必须保持 columns 引用稳定以免每次勾选/渲染卸载单元格丢失焦点
  const columns = useMemo(() => createUserColumns(handlersRef), []);

  const containerTestId = isPending
    ? showSkeleton
      ? 'users-table-skeleton'
      : 'users-table'
    : error
      ? 'users-table-error'
      : items.length === 0
        ? 'users-table-empty'
        : 'users-table';

  const handleToggleMobileSelect = (id: string, checked: boolean) => {
    if (checked) {
      if (!selectedIds.includes(id)) onSelectedIdsChange([...selectedIds, id]);
    } else {
      onSelectedIdsChange(selectedIds.filter((item) => item !== id));
    }
  };

  return (
    <TooltipProvider>
      <div className="space-y-4">
        <div data-testid={containerTestId}>
          {!isPending && !error && items.length === 0 ? (
            hasActiveFilters ? (
              <EmptyState
                icon={SearchX}
                title="没有匹配的用户"
                description="试试更换关键字或清除筛选"
                action={
                  <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
                    清除筛选
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={Users}
                title="暂无用户"
                description="点击「新建用户」创建第一个账号"
                action={
                  <Button type="button" size="sm" onClick={onCreateUser}>
                    <Plus aria-hidden className="h-4 w-4" />
                    新建用户
                  </Button>
                }
              />
            )
          ) : (
            <DataTable
              columns={columns}
              data={items}
              getRowId={(row) => String(row.id)}
              isPending={isPending}
              isRefetching={isRefetching}
              error={error}
              errorTitle="用户列表加载失败"
              onRetry={onRetry}
              emptyTitle={hasActiveFilters ? '没有匹配的用户' : '暂无用户'}
              sort={sort}
              onSortChange={onSortChange}
              selectedIds={selectedIds}
              onSelectedIdsChange={onSelectedIdsChange}
              onRowClick={onRowClick}
              mobileCard={(row) => (
                <UserMobileCard
                  user={row}
                  selected={selectedIds.includes(String(row.id))}
                  onSelectChange={(checked) => handleToggleMobileSelect(String(row.id), checked)}
                  onRowClick={onRowClick}
                  onRecharge={onRecharge}
                  onEdit={onEdit}
                  onDelete={onDelete}
                />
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
            pageSizeOptions={[...USER_PAGE_SIZE_OPTIONS]}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            testId="users-pagination"
          />
        ) : null}
      </div>
    </TooltipProvider>
  );
}
