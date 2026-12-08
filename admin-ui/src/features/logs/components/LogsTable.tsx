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
    meta: {
      className:
        'px-1.5 sm:px-2 text-xs sm:text-sm tabular-nums text-muted-foreground whitespace-normal sm:whitespace-nowrap',
    },
    cell: ({ row }) => {
      const formatted = formatDateTime(row.original.created_at);
      const [date, time] = formatted.split(' ');
      if (!time) return formatted;
      return (
        <span className="inline-flex flex-col leading-tight sm:inline sm:leading-normal">
          <span className="whitespace-nowrap">{date}</span>
          <span className="hidden sm:inline"> </span>
          <span className="whitespace-nowrap">{time}</span>
        </span>
      );
    },
  },
  {
    id: 'operator',
    header: '操作人',
    enableSorting: false,
    meta: { className: 'px-1.5 sm:px-2 whitespace-normal' },
    cell: ({ row }) => <LogOperatorCell log={row.original} />,
  },
  {
    id: 'action',
    header: '操作类型',
    enableSorting: false,
    meta: { className: 'px-1.5 sm:px-2' },
    cell: ({ row }) => {
      const action = row.original.action || '未知操作';
      return (
        <span className="block max-w-16 truncate sm:max-w-44" title={action}>
          {action}
        </span>
      );
    },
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
    meta: { className: 'w-8 px-1 sm:w-9 sm:px-2 text-right' },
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
