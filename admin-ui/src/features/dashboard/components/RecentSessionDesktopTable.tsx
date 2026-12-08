import { Check, Copy, ExternalLink } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatDateTime, formatDuration, formatNumber, shortId } from '@/lib/format';
import { sessionStatusView } from '@/lib/status-labels';
import { viewerUrl } from '@/lib/viewer';
import type { RecentSession } from '../types';
import { isSessionReconnectable } from '../utils';

export type RecentSessionDesktopTableProps = {
  sessions: RecentSession[];
  isPending: boolean;
  isRefetching: boolean;
  copiedId: string | null;
  onOpenDetail: (sessionId: string) => void;
  onRowKeyDown: (event: KeyboardEvent<HTMLElement>, sessionId: string) => void;
  onCopyId: (sessionId: string) => void;
};

const SKELETON_ROWS = [0, 1, 2, 3, 4] as const;

export function RecentSessionDesktopTable({
  sessions,
  isPending,
  isRefetching,
  copiedId,
  onOpenDetail,
  onRowKeyDown,
  onCopyId,
}: RecentSessionDesktopTableProps) {
  const tableHeader = (
    <TableHeader>
      <TableRow>
        <TableHead className="px-1.5 pl-0">用户</TableHead>
        <TableHead className="px-1.5">会话 ID</TableHead>
        <TableHead className="px-1.5">状态</TableHead>
        <TableHead className="hidden px-1.5 min-[1380px]:table-cell">机器</TableHead>
        <TableHead className="px-1.5">时长</TableHead>
        <TableHead className="hidden px-1.5 text-right min-[1380px]:table-cell">已用积分</TableHead>
        <TableHead className="px-1.5">创建时间</TableHead>
        <TableHead className="px-1.5 pr-0 text-right">操作</TableHead>
      </TableRow>
    </TableHeader>
  );

  if (isPending) {
    return (
      <div
        data-testid="dashboard-recent-sessions-skeleton"
        aria-busy="true"
        aria-label="加载中"
        className="px-4 pb-4 md:px-5"
      >
        <Table>
          {tableHeader}
          <TableBody>
            {SKELETON_ROWS.map((idx) => (
              <TableRow key={idx}>
                <TableCell className="px-1.5 pl-0">
                  <Skeleton className="h-4 w-20" />
                </TableCell>
                <TableCell className="px-1.5">
                  <Skeleton className="h-4 w-24" />
                </TableCell>
                <TableCell className="px-1.5">
                  <Skeleton className="h-5 w-14" />
                </TableCell>
                <TableCell className="hidden px-1.5 min-[1380px]:table-cell">
                  <Skeleton className="h-4 w-20" />
                </TableCell>
                <TableCell className="px-1.5">
                  <Skeleton className="h-4 w-12" />
                </TableCell>
                <TableCell className="hidden px-1.5 min-[1380px]:table-cell">
                  <Skeleton className="ml-auto h-4 w-10" />
                </TableCell>
                <TableCell className="px-1.5">
                  <Skeleton className="h-4 w-32" />
                </TableCell>
                <TableCell className="px-1.5 pr-0">
                  <Skeleton className="ml-auto h-6 w-6" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    );
  }

  return (
    <div data-testid="dashboard-recent-sessions" aria-busy={isRefetching || undefined} className="px-4 pb-2 md:px-5">
      <Table>
        {tableHeader}
        <TableBody>
          {sessions.map((session) => {
            const view = sessionStatusView(session.status);
            const detailPath = `/sessions?session=${encodeURIComponent(session.id)}`;
            const username = session.username ?? '—';
            const reconnectable = isSessionReconnectable(session.status);

            return (
              <TableRow
                key={session.id}
                data-testid="recent-session-row"
                data-session-id={session.id}
                tabIndex={0}
                onClick={() => onOpenDetail(session.id)}
                onKeyDown={(event) => onRowKeyDown(event, session.id)}
                className="h-10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <TableCell className="px-1.5 pl-0">
                  <Link
                    to={detailPath}
                    title={username}
                    onClick={(event) => event.stopPropagation()}
                    className="inline-flex min-h-6 max-w-[110px] items-center truncate font-medium text-foreground hover:text-primary hover:underline"
                  >
                    {username}
                  </Link>
                </TableCell>
                <TableCell className="px-1.5">
                  <div
                    className="inline-flex items-center gap-0.5"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    <span
                      data-testid="recent-session-id"
                      data-session-id={session.id}
                      className="font-mono text-xs text-muted-foreground"
                    >
                      {shortId(session.id, 8)}
                    </span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          data-testid="recent-session-id-copy"
                          data-session-id={session.id}
                          aria-label="复制会话 ID"
                          onClick={(event) => {
                            event.stopPropagation();
                            onCopyId(session.id);
                          }}
                          className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {copiedId === session.id ? (
                            <Check aria-hidden className="h-3.5 w-3.5 text-success" />
                          ) : (
                            <Copy aria-hidden className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>复制会话 ID</TooltipContent>
                    </Tooltip>
                  </div>
                </TableCell>
                <TableCell className="px-1.5">
                  <StatusBadge tone={view.tone}>{view.label}</StatusBadge>
                </TableCell>
                <TableCell className="hidden max-w-[115px] truncate px-1.5 text-foreground min-[1380px]:table-cell">
                  {session.machine_name ?? '—'}
                </TableCell>
                <TableCell className="px-1.5 tabular-nums text-foreground">
                  {formatDuration(session.duration ?? 0)}
                </TableCell>
                <TableCell className="hidden px-1.5 text-right tabular-nums text-foreground min-[1380px]:table-cell">
                  {formatNumber(session.credits_used ?? 0)}
                </TableCell>
                <TableCell className="px-1.5 text-xs tabular-nums text-muted-foreground">
                  {formatDateTime(session.created_at)}
                </TableCell>
                <TableCell className="px-1.5 pr-0 text-right">
                  {reconnectable ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <a
                          href={viewerUrl(session.id)}
                          target="_blank"
                          rel="noreferrer noopener"
                          aria-label="打开查看器"
                          data-testid="recent-session-viewer"
                          data-session-id={session.id}
                          onClick={(event) => event.stopPropagation()}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <ExternalLink aria-hidden className="h-3.5 w-3.5" />
                        </a>
                      </TooltipTrigger>
                      <TooltipContent>打开查看器</TooltipContent>
                    </Tooltip>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
