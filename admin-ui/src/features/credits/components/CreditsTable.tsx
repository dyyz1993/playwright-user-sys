import type { ColumnDef } from '@tanstack/react-table';
import { Coins, EllipsisVertical } from 'lucide-react';
import { Link } from 'react-router-dom';
import { DataTable, type SortState } from '@/components/shared/DataTable';
import { EmptyState } from '@/components/shared/EmptyState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { formatDateTime, formatNumber } from '@/lib/format';
import { creditTypeView } from '@/lib/status-labels';
import { cn } from '@/lib/utils';
import type { CreditHistoryItem } from '../types';
import { formatCreditChange, getCreditActionSign } from '../utils';

export type CreditsTableProps = {
  items: CreditHistoryItem[];
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
  onRetry: () => void;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  sort: SortState;
  onSortChange: (next: SortState) => void;
};

const EMPTY_SELECTED: string[] = [];
const NOOP_SELECT = () => {};

const creditColumns: ColumnDef<CreditHistoryItem, unknown>[] = [
  {
    id: 'created_at',
    header: '时间',
    accessorKey: 'created_at',
    enableSorting: true,
    meta: { className: 'w-[96px] px-2 whitespace-normal md:w-[176px] md:px-4 md:whitespace-nowrap' },
    cell: ({ row }) => {
      const formatted = formatDateTime(row.original.created_at);
      const [datePart, timePart] = formatted.split(' ');
      if (!timePart) {
        return <span className="font-mono text-xs tabular-nums md:text-sm">{formatted}</span>;
      }
      return (
        <span className="inline-flex flex-col font-mono text-xs leading-tight tabular-nums md:flex-row md:gap-1.5 md:text-sm md:leading-normal">
          <span className="whitespace-nowrap">{datePart}</span>
          <span className="whitespace-nowrap">{timePart}</span>
        </span>
      );
    },
  },
  {
    id: 'user',
    header: '用户',
    accessorKey: 'username',
    enableSorting: false,
    meta: { className: 'max-w-[140px] px-1.5 md:max-w-none md:px-4' },
    cell: ({ row }) => {
      const { user_id: userId, username } = row.original;
      if (username === null) {
        return (
          <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground md:gap-2">
            <UserAvatar username={null} size="sm" />
            <span className="truncate">已删除的用户（ID {userId}）</span>
          </div>
        );
      }
      return (
        <div className="flex min-w-0 items-center gap-1.5 md:gap-2">
          <UserAvatar username={username} size="sm" />
          <Link
            to={`/users?user=${userId}`}
            data-testid="credits-row-user"
            className="inline-flex min-h-6 -my-0.5 min-w-0 max-w-[66px] items-center font-medium text-primary hover:underline sm:max-w-[160px]"
          >
            <span className="truncate">{username}</span>
          </Link>
          <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">ID {userId}</span>
        </div>
      );
    },
  },
  {
    id: 'action',
    header: '类型',
    accessorKey: 'action',
    enableSorting: false,
    meta: { className: 'hidden md:table-cell' },
    cell: ({ row }) => {
      const view = creditTypeView(row.original.action);
      return <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;
    },
  },
  {
    id: 'amount',
    header: '变动',
    accessorKey: 'amount',
    enableSorting: false,
    meta: { align: 'right', className: 'px-1.5 text-right md:px-4' },
    cell: ({ row }) => {
      const sign = getCreditActionSign(row.original.action);
      return (
        <span
          className={cn(
            'font-mono text-xs font-medium tabular-nums whitespace-nowrap md:text-sm',
            sign > 0 && 'text-success-text',
            sign < 0 && 'text-muted-foreground'
          )}
        >
          {formatCreditChange(sign, row.original.amount)}
        </span>
      );
    },
  },
  {
    id: 'balance_after',
    header: '变动后余额',
    accessorKey: 'balance_after',
    enableSorting: false,
    meta: { align: 'right', className: 'hidden lg:table-cell text-right' },
    cell: ({ row }) => (
      <span className="font-mono tabular-nums whitespace-nowrap">{formatNumber(row.original.balance_after)}</span>
    ),
  },
  {
    id: 'description',
    header: '说明',
    accessorKey: 'description',
    enableSorting: false,
    meta: { className: 'hidden lg:table-cell max-w-[320px]' },
    cell: ({ row }) => {
      const text = row.original.description;
      if (!text) {
        return <span className="text-muted-foreground">—</span>;
      }
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} className="block max-w-[320px] truncate text-foreground">
              {text}
            </span>
          </TooltipTrigger>
          <TooltipContent className="max-w-sm break-words">{text}</TooltipContent>
        </Tooltip>
      );
    },
  },
  {
    id: 'more',
    header: '',
    enableSorting: false,
    meta: { className: 'w-8 px-1 text-right lg:hidden' },
    cell: ({ row }) => {
      const view = creditTypeView(row.original.action);
      const description = row.original.description || '—';
      return (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label="更多信息">
              <EllipsisVertical aria-hidden className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64 p-2">
            <DropdownMenuItem
              onSelect={(event) => event.preventDefault()}
              className="flex items-center justify-between gap-3 md:hidden"
            >
              <span className="text-xs text-muted-foreground">类型</span>
              <StatusBadge tone={view.tone}>{view.label}</StatusBadge>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={(event) => event.preventDefault()}
              className="flex items-center justify-between gap-3"
            >
              <span className="text-xs text-muted-foreground">变动后余额</span>
              <span className="font-mono text-sm tabular-nums">{formatNumber(row.original.balance_after)}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={(event) => event.preventDefault()} className="flex flex-col items-start gap-1">
              <span className="text-xs text-muted-foreground">说明</span>
              <span className="break-words text-xs text-foreground">{description}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      );
    },
  },
];

export function CreditsTable({
  items,
  isPending,
  isRefetching,
  error,
  onRetry,
  hasActiveFilters,
  onResetFilters,
  sort,
  onSortChange,
}: CreditsTableProps) {
  if (!isPending && !error && items.length === 0) {
    return (
      <div data-testid="credits-table-empty">
        <EmptyState
          icon={Coins}
          title={hasActiveFilters ? '没有符合条件的积分流水' : '还没有积分流水'}
          description={hasActiveFilters ? '换一个用户、类型或日期范围试试' : '用户创建或结束会话后会出现积分流水'}
          action={
            hasActiveFilters ? (
              <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
                清除筛选
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  }

  const containerTestId = isPending ? 'credits-table-skeleton' : error ? 'credits-table-error' : 'credits-table';

  return (
    <TooltipProvider>
      <div data-testid={containerTestId}>
        <DataTable
          columns={creditColumns}
          data={items}
          getRowId={(row) => String(row.id)}
          isPending={isPending}
          isRefetching={isRefetching}
          error={error}
          errorTitle="积分明细加载失败"
          onRetry={onRetry}
          emptyTitle="还没有积分流水"
          sort={sort}
          onSortChange={onSortChange}
          selectedIds={EMPTY_SELECTED}
          onSelectedIdsChange={NOOP_SELECT}
        />
      </div>
    </TooltipProvider>
  );
}
