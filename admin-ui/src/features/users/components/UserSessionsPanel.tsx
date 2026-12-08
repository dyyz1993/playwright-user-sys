import { LoaderCircle, MonitorPlay } from 'lucide-react';
import { useEffect, useState } from 'react';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime, formatDuration, formatNumber } from '@/lib/format';
import { sessionStatusView } from '@/lib/status-labels';
import { useUserSessionList } from '../api';
import type { UserSessionItem } from '../types';

export type UserSessionsPanelProps = {
  userId: number;
  onSessionClick: (sessionId: string) => void;
};

function isSameSessionPage(prev: UserSessionItem[] | undefined, next: UserSessionItem[]): boolean {
  return Boolean(
    prev &&
      prev.length === next.length &&
      prev.every((item, idx) => item.id === next[idx]?.id && item.status === next[idx]?.status)
  );
}

export function UserSessionsPanel({ userId, onSessionClick }: UserSessionsPanelProps) {
  const [page, setPage] = useState(1);
  const [pagesByNum, setPagesByNum] = useState<Record<number, UserSessionItem[]>>({});
  const [total, setTotal] = useState(0);

  const query = useUserSessionList(userId, page);

  useEffect(() => {
    setPage(1);
    setPagesByNum({});
    setTotal(0);
  }, [userId]);

  useEffect(() => {
    if (!query.data) return;
    const { page: pageNum, items: nextItems, total: nextTotal } = query.data;
    setTotal((prev) => (prev === nextTotal ? prev : nextTotal));
    setPagesByNum((prev) => (isSameSessionPage(prev[pageNum], nextItems) ? prev : { ...prev, [pageNum]: nextItems }));
  }, [query.data]);

  const items: UserSessionItem[] = Object.keys(pagesByNum)
    .map(Number)
    .sort((a, b) => a - b)
    .flatMap((p) => pagesByNum[p] ?? []);

  if (page === 1 && query.isPending && items.length === 0) {
    return (
      <div className="space-y-2 py-2" aria-busy="true">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }

  if (page === 1 && query.error && items.length === 0) {
    return (
      <ErrorState title="最近会话加载失败" message={query.error.message} onRetry={() => void query.refetch()} compact />
    );
  }

  if (!query.isPending && items.length === 0) {
    return <EmptyState icon={MonitorPlay} title="暂无会话" />;
  }

  const hasMore = items.length < total;

  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-md border">
        {items.map((session) => {
          const status = sessionStatusView(session.status);
          return (
            <li key={session.id}>
              <button
                type="button"
                data-testid="user-drawer-session-row"
                data-session-id={session.id}
                onClick={() => onSessionClick(session.id)}
                className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                    <span className="truncate font-mono text-xs text-foreground">{session.machine_id ?? '—'}</span>
                  </div>
                  <p className="text-xs text-muted-foreground tabular-nums">{formatDateTime(session.created_at)}</p>
                </div>
                <div className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                  <div className="text-foreground">{formatDuration(session.duration)}</div>
                  <div>积分 {formatNumber(session.credits_used)}</div>
                </div>
              </button>
            </li>
          );
        })}
      </ul>

      {query.error && items.length > 0 ? (
        <ErrorState
          title="最近会话加载失败"
          message={query.error.message}
          onRetry={() => void query.refetch()}
          compact
        />
      ) : null}

      {hasMore ? (
        <div className="flex justify-center pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="user-drawer-load-more"
            disabled={query.isFetching}
            onClick={() => setPage((prev) => prev + 1)}
          >
            {query.isFetching ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" /> : null}
            加载更多
          </Button>
        </div>
      ) : total > 0 ? (
        <p className="py-1 text-center text-xs text-muted-foreground">已显示全部 {formatNumber(total)} 条</p>
      ) : null}
    </div>
  );
}
