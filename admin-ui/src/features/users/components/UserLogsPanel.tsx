import { ChevronDown, ChevronUp, LoaderCircle, ScrollText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime, formatJson, formatNumber } from '@/lib/format';
import { useUserLogList } from '../api';
import type { UserLogItem } from '../types';

export type UserLogsPanelProps = {
  userId: number;
  enabled: boolean;
};

function isSameLogPage(prev: UserLogItem[] | undefined, next: UserLogItem[]): boolean {
  return Boolean(prev && prev.length === next.length && prev.every((item, idx) => item.id === next[idx]?.id));
}

export function UserLogsPanel({ userId, enabled }: UserLogsPanelProps) {
  const [page, setPage] = useState(1);
  const [pagesByNum, setPagesByNum] = useState<Record<number, UserLogItem[]>>({});
  const [total, setTotal] = useState(0);
  const [expandedIds, setExpandedIds] = useState<number[]>([]);

  const query = useUserLogList(userId, page, enabled);

  useEffect(() => {
    setPage(1);
    setPagesByNum({});
    setTotal(0);
    setExpandedIds([]);
  }, [userId]);

  useEffect(() => {
    if (!query.data) return;
    const { page: pageNum, items: nextItems, total: nextTotal } = query.data;
    setTotal((prev) => (prev === nextTotal ? prev : nextTotal));
    setPagesByNum((prev) => (isSameLogPage(prev[pageNum], nextItems) ? prev : { ...prev, [pageNum]: nextItems }));
  }, [query.data]);

  if (!enabled) return null;

  const items: UserLogItem[] = Object.keys(pagesByNum)
    .map(Number)
    .sort((a, b) => a - b)
    .flatMap((p) => pagesByNum[p] ?? []);

  if (page === 1 && query.isPending && items.length === 0) {
    return (
      <div className="space-y-2 py-2" aria-busy="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  if (page === 1 && query.error && items.length === 0) {
    return (
      <ErrorState title="操作日志加载失败" message={query.error.message} onRetry={() => void query.refetch()} compact />
    );
  }

  if (!query.isPending && items.length === 0) {
    return <EmptyState icon={ScrollText} title="暂无操作日志" />;
  }

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const hasMore = items.length < total;

  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-md border">
        {items.map((log) => {
          const isOpen = expandedIds.includes(log.id);
          return (
            <li key={log.id} className="text-sm">
              <button
                type="button"
                data-testid="user-drawer-log-row"
                data-log-id={String(log.id)}
                aria-expanded={isOpen}
                onClick={() => toggleExpand(log.id)}
                className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {formatDateTime(log.created_at)}
                </span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-mono text-xs text-foreground">{log.action}</span>
                  {isOpen ? (
                    <ChevronUp aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  )}
                </span>
              </button>
              {isOpen ? (
                <div className="border-t bg-muted/40 px-3 py-2">
                  {log.details !== null && log.details !== undefined ? (
                    <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all font-mono text-xs leading-5 text-foreground">
                      <code>{formatJson(log.details)}</code>
                    </pre>
                  ) : (
                    <p className="text-xs text-muted-foreground">无详情</p>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {query.error && items.length > 0 ? (
        <ErrorState
          title="操作日志加载失败"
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
