import { ChevronRight } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { CopyButton } from '@/components/shared/CopyButton';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime, formatDuration, formatNumber, shortId } from '@/lib/format';
import { sessionStatusView } from '@/lib/status-labels';
import { MACHINE_SESSIONS_LIMIT } from '../constants';
import type { MachineSessionItem } from '../types';
import { sortMachineSessions } from '../utils';

export type MachineSessionsListProps = {
  machineId: string;
  sessions?: MachineSessionItem[];
  isPending: boolean;
  error: Error | null;
  onRetry: () => void;
  onNavigateBefore: () => void;
};

export function MachineSessionsList({
  machineId,
  sessions,
  isPending,
  error,
  onRetry,
  onNavigateBefore,
}: MachineSessionsListProps) {
  const navigate = useNavigate();
  const sorted = sessions ? sortMachineSessions(sessions) : [];
  const reachedCap = sorted.length >= MACHINE_SESSIONS_LIMIT;
  const allSessionsPath = `/sessions?machine=${encodeURIComponent(machineId)}`;

  const navigateAfterClose = (target: string) => {
    onNavigateBefore();
    navigate(target);
  };

  return (
    <section data-testid="machine-sessions" className="space-y-3 border-t pt-4">
      <div className="space-y-0.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-foreground">这台机器上的会话</h3>
          {!isPending && !error ? (
            <span className="text-xs text-muted-foreground tabular-nums">进行中 {sorted.length} 个</span>
          ) : null}
        </div>
        {!isPending && !error && reachedCap ? (
          <p className="text-xs text-muted-foreground">只显示最近 {MACHINE_SESSIONS_LIMIT} 个</p>
        ) : null}
      </div>

      {isPending ? (
        <div className="space-y-2" aria-busy="true" aria-label="加载中">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : error ? (
        <div data-testid="machine-sessions-error">
          <ErrorState title="会话列表加载失败" message={error.message} onRetry={onRetry} compact />
        </div>
      ) : sorted.length === 0 ? (
        <EmptyState title="这台机器上没有进行中的会话" testId="machine-sessions-empty" />
      ) : (
        <div className="divide-y rounded-lg border md:max-h-80 md:overflow-y-auto">
          {sorted.map((session) => {
            const view = sessionStatusView(session.status);
            const sessionPath = `/sessions?session=${encodeURIComponent(session.id)}`;
            const userPath = `/users?user=${encodeURIComponent(String(session.user_id))}`;
            return (
              <div
                key={session.id}
                role="button"
                tabIndex={0}
                onClick={() => navigateAfterClose(sessionPath)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    navigateAfterClose(sessionPath);
                  }
                }}
                className="flex cursor-pointer flex-col gap-1.5 px-3 py-2.5 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <StatusBadge tone={view.tone}>{view.label}</StatusBadge>
                    <span className="truncate font-mono text-xs text-foreground" title={session.id}>
                      {shortId(session.id)}
                    </span>
                    <CopyButton value={session.id} />
                  </div>
                  <Link
                    to={userPath}
                    onClick={(event) => {
                      event.stopPropagation();
                      onNavigateBefore();
                    }}
                    className="inline-flex min-h-6 shrink-0 items-center text-xs text-primary hover:underline"
                  >
                    用户 ID {session.user_id}
                  </Link>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate tabular-nums">
                    {formatDuration(session.duration)} · 积分 {formatNumber(session.credits_used)} ·{' '}
                    {formatDateTime(session.created_at)}
                  </span>
                  <Link
                    to={sessionPath}
                    onClick={(event) => {
                      event.stopPropagation();
                      onNavigateBefore();
                    }}
                    className="inline-flex min-h-6 shrink-0 items-center gap-0.5 text-primary hover:underline"
                  >
                    详情
                    <ChevronRight aria-hidden className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="pt-1">
        <Link
          to={allSessionsPath}
          data-testid="machine-sessions-all"
          onClick={() => onNavigateBefore()}
          className="inline-flex min-h-6 items-center gap-1 text-sm text-primary hover:underline"
        >
          在会话页查看这台机器的全部会话
          <ChevronRight aria-hidden className="h-4 w-4" />
        </Link>
      </div>
    </section>
  );
}
