import type { ColumnDef } from '@tanstack/react-table';
import { ChevronRight, EllipsisVertical } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatDateTime } from '@/lib/format';
import type { LogListItem } from '../types';
import { LogOperatorCell } from './LogOperatorCell';

export const logColumns: ColumnDef<LogListItem, unknown>[] = [
  {
    id: 'created_at',
    header: '时间',
    enableSorting: false,
    meta: { className: 'tabular-nums text-muted-foreground whitespace-normal sm:whitespace-nowrap' },
    cell: ({ row }) => {
      const formatted = formatDateTime(row.original.created_at);
      const [date, time] = formatted.split(' ');
      if (!time) return formatted;
      return (
        <span className="inline-flex flex-col leading-tight sm:inline sm:leading-normal">
          <span>{date}</span>
          <span className="hidden sm:inline"> </span>
          <span>{time}</span>
        </span>
      );
    },
  },
  {
    id: 'operator',
    header: '操作人',
    enableSorting: false,
    meta: { className: 'whitespace-normal' },
    cell: ({ row }) => <LogOperatorCell log={row.original} />,
  },
  {
    id: 'action',
    header: '操作类型',
    enableSorting: false,
    meta: { className: 'max-w-28 truncate sm:max-w-44' },
    cell: ({ row }) => row.original.action || '未知操作',
  },
  {
    id: 'target',
    header: '目标用户',
    enableSorting: false,
    meta: { className: 'hidden xl:table-cell' },
    cell: ({ row }) =>
      row.original.target_user_id !== null ? (
        <Link
          to={`/users?user=${row.original.target_user_id}`}
          onClick={(event) => event.stopPropagation()}
          className="text-primary hover:underline"
        >
          用户 #{row.original.target_user_id}
        </Link>
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
  },
  {
    id: 'chevron',
    header: '',
    enableSorting: false,
    meta: { className: 'w-9 text-right' },
    cell: ({ row }) => (
      <div className="flex items-center justify-end">
        <ChevronRight aria-hidden className="hidden h-4 w-4 text-muted-foreground xl:inline-block" />
        <div className="xl:hidden" onClick={(event) => event.stopPropagation()}>
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label="更多">
                <EllipsisVertical aria-hidden className="h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-56 p-3 text-sm">
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">目标用户</div>
                <div>
                  {row.original.target_user_id !== null ? (
                    <Link to={`/users?user=${row.original.target_user_id}`} className="text-primary hover:underline">
                      用户 #{row.original.target_user_id}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </div>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </div>
    ),
  },
];
