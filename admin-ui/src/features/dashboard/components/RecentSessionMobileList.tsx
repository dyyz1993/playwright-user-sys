import { Check, Copy, ExternalLink } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime, formatDuration, formatNumber, shortId } from '@/lib/format';
import { sessionStatusView } from '@/lib/status-labels';
import { viewerUrl } from '@/lib/viewer';
import type { RecentSession } from '../types';
import { isSessionReconnectable } from '../utils';

export type RecentSessionMobileListProps = {
  sessions: RecentSession[];
  isPending: boolean;
  isRefetching: boolean;
  copiedId: string | null;
  onOpenDetail: (sessionId: string) => void;
  onRowKeyDown: (event: KeyboardEvent<HTMLElement>, sessionId: string) => void;
  onCopyId: (sessionId: string) => void;
};

const SKELETON_ROWS = [0, 1, 2, 3, 4] as const;

export function RecentSessionMobileList({
  sessions,
  isPending,
  isRefetching,
  copiedId,
  onOpenDetail,
  onRowKeyDown,
  onCopyId,
}: RecentSessionMobileListProps) {
  if (isPending) {
    return (
      <div data-testid="dashboard-recent-sessions-skeleton" aria-busy="true" aria-label="加载中" className="space-y-3">
        {SKELETON_ROWS.map((idx) => (
          <div key={idx} className="space-y-2 rounded-xl border bg-card p-3.5 shadow-sm">
            <div className="flex items-center justify-between">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-5 w-14" />
            </div>
            <Skeleton className="h-3.5 w-48" />
            <Skeleton className="h-3.5 w-36" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div data-testid="dashboard-recent-sessions" aria-busy={isRefetching || undefined} className="space-y-3">
      {sessions.map((session) => {
        const view = sessionStatusView(session.status);
        const detailPath = `/sessions?session=${encodeURIComponent(session.id)}`;
        const username = session.username ?? '—';
        const reconnectable = isSessionReconnectable(session.status);

        return (
          <div
            key={session.id}
            data-testid="recent-session-row"
            data-session-id={session.id}
            tabIndex={0}
            onClick={() => onOpenDetail(session.id)}
            onKeyDown={(event) => onRowKeyDown(event, session.id)}
            className="cursor-pointer space-y-2 rounded-xl border bg-card p-3.5 shadow-sm transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex items-center justify-between gap-2">
              <Link
                to={detailPath}
                onClick={(event) => event.stopPropagation()}
                className="inline-flex min-h-6 min-w-0 items-center truncate font-medium text-foreground hover:text-primary hover:underline"
              >
                {username}
              </Link>
              <StatusBadge tone={view.tone}>{view.label}</StatusBadge>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span
                className="inline-flex items-center gap-1"
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <span data-testid="recent-session-id" data-session-id={session.id} className="font-mono">
                  {shortId(session.id, 8)}
                </span>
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
              </span>
              <span className="truncate">{session.machine_name ?? '—'}</span>
              <span aria-hidden>·</span>
              <span className="tabular-nums">{formatDuration(session.duration ?? 0)}</span>
              <span aria-hidden>·</span>
              <span className="tabular-nums">{`积分 ${formatNumber(session.credits_used ?? 0)}`}</span>
            </div>

            <div className="text-xs tabular-nums text-muted-foreground">{formatDateTime(session.created_at)}</div>

            <div
              className="flex flex-wrap items-center justify-end gap-2 pt-1"
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="recent-session-detail"
                data-session-id={session.id}
                onClick={() => onOpenDetail(session.id)}
              >
                查看详情
              </Button>
              {reconnectable ? (
                <Button variant="outline" size="sm" asChild>
                  <a
                    href={viewerUrl(session.id)}
                    target="_blank"
                    rel="noreferrer noopener"
                    aria-label="打开查看器"
                    data-testid="recent-session-viewer"
                    data-session-id={session.id}
                  >
                    <ExternalLink aria-hidden className="h-3.5 w-3.5" />
                    打开查看器
                  </a>
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
