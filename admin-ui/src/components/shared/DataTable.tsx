import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type RowSelectionState,
  type SortingState,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp, LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import { cn } from '@/lib/utils';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { TableSkeleton } from './TableSkeleton';

export type SortState = { field: string; order: 'asc' | 'desc' } | null;

export type DataTableProps<TData> = {
  columns: ColumnDef<TData, unknown>[];
  data: TData[];
  getRowId: (row: TData) => string;
  isPending: boolean;
  error: Error | null;
  onRetry?: () => void;
  emptyTitle: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  sort: SortState;
  onSortChange: (next: SortState) => void;
  selectedIds: string[];
  onSelectedIdsChange: (ids: string[]) => void;
  onRowClick?: (row: TData) => void;
  mobileCard?: (row: TData) => ReactNode;
  isRefetching?: boolean;
  testId?: string;
  errorTitle?: string;
};

export function DataTable<TData>(props: DataTableProps<TData>) {
  const {
    columns,
    data,
    getRowId,
    isPending,
    error,
    onRetry,
    emptyTitle,
    emptyDescription,
    emptyAction,
    sort,
    onSortChange,
    selectedIds,
    onSelectedIdsChange,
    onRowClick,
    mobileCard,
    isRefetching,
    testId,
    errorTitle,
  } = props;

  const showSkeleton = useDelayedPending(isPending);
  const sorting: SortingState = useMemo(() => (sort ? [{ id: sort.field, desc: sort.order === 'desc' }] : []), [sort]);
  const rowSelection: RowSelectionState = useMemo(
    () => Object.fromEntries(selectedIds.map((id) => [id, true])),
    [selectedIds]
  );

  const table = useReactTable({
    data,
    columns,
    getRowId,
    state: { sorting, rowSelection },
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater;
      const first = next[0];
      onSortChange(first ? { field: first.id, order: first.desc ? 'desc' : 'asc' } : null);
    },
    onRowSelectionChange: (updater) => {
      const next = typeof updater === 'function' ? updater(rowSelection) : updater;
      onSelectedIdsChange(Object.keys(next).filter((id) => next[id]));
    },
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    enableRowSelection: true,
    enableMultiRowSelection: true,
  });

  if (isPending) {
    return showSkeleton ? <TableSkeleton rows={5} testId={testId} /> : <div className="min-h-40" aria-busy="true" />;
  }
  if (error)
    return <ErrorState title={errorTitle ?? '加载失败'} message={error.message} onRetry={onRetry} testId={testId} />;
  if (data.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} testId={testId} />;
  }

  const refreshIndicator = isRefetching ? (
    <LoaderCircle
      className="absolute right-2 top-2 z-20 hidden h-4 w-4 animate-spin text-muted-foreground md:block"
      aria-label="刷新中"
    />
  ) : null;
  const refreshBar = isRefetching ? (
    <span className="absolute inset-x-0 top-0 h-0.5 overflow-hidden md:hidden" aria-hidden="true">
      <span className="block h-full w-1/3 animate-refetch rounded-full bg-primary" />
    </span>
  ) : null;

  const tableNode = (
    <Table className="table">
      <TableHeader>
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id}>
            {group.headers.map((header) => {
              const canSort = header.column.getCanSort();
              const sorted = header.column.getIsSorted();
              return (
                <TableHead
                  key={header.id}
                  colSpan={header.colSpan}
                  className={cn(header.column.columnDef.meta?.className)}
                  aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
                >
                  {header.isPlaceholder ? null : canSort ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 font-medium hover:text-foreground"
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      {sorted === 'asc' ? (
                        <ArrowUp aria-hidden className="inline-block h-3.5 w-3.5" />
                      ) : sorted === 'desc' ? (
                        <ArrowDown aria-hidden className="inline-block h-3.5 w-3.5" />
                      ) : null}
                    </button>
                  ) : (
                    flexRender(header.column.columnDef.header, header.getContext())
                  )}
                </TableHead>
              );
            })}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => (
          <TableRow
            key={row.id}
            data-row-id={row.id}
            data-state={row.getIsSelected() ? 'selected' : undefined}
            tabIndex={onRowClick ? 0 : undefined}
            onClick={() => onRowClick?.(row.original)}
            onKeyDown={(event) => {
              if (!onRowClick) return;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onRowClick(row.original);
              }
            }}
            className={cn(
              onRowClick && 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            )}
          >
            {row.getVisibleCells().map((cell) => (
              <TableCell key={cell.id} className={cn(cell.column.columnDef.meta?.className)}>
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  if (!mobileCard) {
    return (
      <div className="relative rounded-lg border bg-card" data-testid={testId} aria-busy={isRefetching || undefined}>
        {refreshIndicator}
        {tableNode}
      </div>
    );
  }

  return (
    <div className="relative rounded-lg border bg-card" data-testid={testId} aria-busy={isRefetching || undefined}>
      <div className="hidden md:block">
        {refreshIndicator}
        {tableNode}
      </div>
      <div className="md:hidden">
        {refreshBar}
        <ul className="divide-y">
          {data.map((row) => {
            const id = getRowId(row);
            return (
              <li
                key={id}
                data-row-id={id}
                data-state={selectedIds.includes(id) ? 'selected' : undefined}
                className="mcard p-3"
              >
                {mobileCard(row)}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
