import { ErrorState } from '@/components/shared/ErrorState';
import { StatCard } from '@/components/shared/StatCard';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDuration, formatNumber } from '@/lib/format';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import type { SessionListParams } from '../schemas';
import type { SessionStats } from '../types';
import { getDateScopeLabel } from '../utils';

export type SessionStatsCardsProps = {
  stats: SessionStats | undefined;
  isPending: boolean;
  error: Error | null;
  onRetry: () => void;
  dateRange: SessionListParams['dateRange'];
  startDate: string | undefined;
  endDate: string | undefined;
};

export function SessionStatsCards({
  stats,
  isPending,
  error,
  onRetry,
  dateRange,
  startDate,
  endDate,
}: SessionStatsCardsProps) {
  const showSkeleton = useDelayedPending(isPending);
  const scopeLabel = getDateScopeLabel(dateRange, startDate, endDate);

  if (error && !stats) {
    return (
      <div className="space-y-2">
        <ErrorState
          compact
          title="统计数据加载失败"
          message={error.message ? `统计数据加载失败：${error.message}` : '统计数据加载失败'}
          onRetry={onRetry}
          testId="session-stats-error"
        />
        <p className="text-xs text-muted-foreground">
          统计口径：{scopeLabel}。统计只随日期范围变化，不受状态和用户筛选影响
        </p>
      </div>
    );
  }

  if (isPending && !stats) {
    return (
      <div className="space-y-2">
        {showSkeleton ? (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" data-testid="session-stats-skeleton" aria-busy="true">
            {Array.from({ length: 4 }, (_, index) => (
              <Card key={index} className="min-w-0 py-4">
                <CardContent className="space-y-2 px-4">
                  <Skeleton className="h-3.5 w-16" />
                  <Skeleton className="h-7 w-20" />
                  <Skeleton className="h-3.5 w-24" />
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <div className="min-h-[104px]" aria-busy="true" />
        )}
        <p className="text-xs text-muted-foreground">
          统计口径：{scopeLabel}。统计只随日期范围变化，不受状态和用户筛选影响
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" data-testid="session-stats">
        <StatCard
          label="总会话"
          value={formatNumber(stats?.total ?? 0)}
          hint={`已结束 ${formatNumber(stats?.ended ?? 0)}`}
          testId="session-stat-total"
        />
        <StatCard
          label="进行中"
          value={formatNumber(stats?.active ?? 0)}
          hint={`平均时长 ${formatDuration(stats?.avgDuration ?? 0)}`}
          testId="session-stat-active"
        />
        <StatCard label="异常" value={formatNumber(stats?.error ?? 0)} testId="session-stat-error" />
        <StatCard
          label="已消耗积分"
          value={formatNumber(stats?.totalCreditsUsed ?? 0)}
          hint={`总时长 ${formatDuration(stats?.totalDuration ?? 0)}`}
          testId="session-stat-credits"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        统计口径：{scopeLabel}。统计只随日期范围变化，不受状态和用户筛选影响
      </p>
    </div>
  );
}
