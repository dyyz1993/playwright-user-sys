import { CircleAlert, Coins, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDuration, formatNumber } from '@/lib/format';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import type { MyStats } from '../types';

type CreditsCardProps = {
  balance: number | undefined;
  stats: MyStats | undefined;
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
};

export function CreditsCard({ balance, stats, isPending, isError, onRetry }: CreditsCardProps) {
  const showSkeleton = useDelayedPending(isPending);

  const used = stats?.total_credits_used ?? 0;
  const total = (balance ?? 0) + used;
  const hasProgress = !isError && !isPending && balance !== undefined && stats !== undefined && total > 0;
  const usedPercent = hasProgress ? Math.round((used / total) * 100) : 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Coins aria-hidden className="h-4 w-4 text-muted-foreground" />
          积分
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">当前余额</span>
          <span data-testid="profile-balance" className="font-semibold tabular-nums">
            {balance !== undefined ? formatNumber(balance) : '—'}
          </span>
        </div>

        {isError ? (
          <div
            data-testid="profile-credits-error"
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
          >
            <div className="flex min-w-0 items-center gap-2 text-destructive-text">
              <CircleAlert aria-hidden className="h-4 w-4 shrink-0" />
              <span>积分信息加载失败</span>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={onRetry} data-testid="profile-credits-retry">
              <RotateCw aria-hidden className="h-3.5 w-3.5" />
              重试
            </Button>
          </div>
        ) : showSkeleton ? (
          <div className="space-y-2.5">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-2 w-full" />
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">已用积分</span>
              <span data-testid="profile-credits-used" className="font-semibold tabular-nums">
                {stats ? formatNumber(stats.total_credits_used) : '—'}
              </span>
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">会话总数</span>
              <span data-testid="profile-sessions" className="font-semibold tabular-nums">
                {stats ? formatNumber(stats.total_sessions) : '—'}
              </span>
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">累计时长</span>
              <span data-testid="profile-duration" className="font-semibold tabular-nums">
                {stats ? formatDuration(stats.total_duration) : '—'}
              </span>
            </div>
            {hasProgress ? (
              <div className="flex items-center gap-3 pt-1">
                <Progress value={usedPercent} aria-label="积分使用率" className="h-2 flex-1" />
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">已用 {usedPercent}%</span>
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
