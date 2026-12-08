import { CircleAlert, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { formatNumber } from '@/lib/format';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import type { DashboardStats } from '../types';
import { calcOnlineRate } from '../utils';

export type StatsCardsProps = {
  data: DashboardStats | undefined;
  isPending: boolean;
  isRefetching?: boolean;
  error: Error | null;
  onRetry: () => void;
};

const SKELETON_LABELS = ['活跃会话', '在线机器', '总用户', '已用积分'] as const;

function KpiCard({
  label,
  value,
  hint,
  footer,
  testId,
}: {
  label: string;
  value: string;
  hint: string;
  footer?: ReactNode;
  testId: string;
}) {
  return (
    <Card className="min-w-0 gap-0 py-4" data-testid={testId}>
      <CardContent className="space-y-1.5 px-4">
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        <div className="font-mono text-[28px] leading-8 font-bold tabular-nums tracking-tight text-foreground">
          {value}
        </div>
        <p className="text-xs leading-4.5 text-muted-foreground">{hint}</p>
        {footer}
      </CardContent>
    </Card>
  );
}

export function StatsCards({ data, isPending, isRefetching = false, error, onRetry }: StatsCardsProps) {
  const showSkeleton = useDelayedPending(isPending);

  if (isPending) {
    if (!showSkeleton) {
      return <div className="min-h-[120px]" aria-busy="true" />;
    }
    return (
      <div
        data-testid="dashboard-stats-skeleton"
        aria-busy="true"
        aria-label="加载中"
        className="grid grid-cols-2 gap-4 lg:grid-cols-4"
      >
        {SKELETON_LABELS.map((label) => (
          <Card key={label} className="min-w-0 gap-0 py-4">
            <CardContent className="space-y-2.5 px-4">
              <p className="text-sm font-medium text-muted-foreground">{label}</p>
              <Skeleton className="h-8 w-20" />
              <Skeleton className="h-4 w-28" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  if (error || !data) {
    return (
      <div
        data-testid="dashboard-stats-error"
        role="alert"
        className="flex flex-col items-center justify-center rounded-xl border bg-card px-6 py-10 text-center"
      >
        <CircleAlert aria-hidden className="mb-3 h-10 w-10 text-destructive" />
        <p className="text-base font-medium text-foreground">统计数据加载失败</p>
        {error?.message ? <p className="mt-1 max-w-md text-sm text-muted-foreground">{error.message}</p> : null}
        <Button type="button" variant="outline" className="mt-4" onClick={onRetry} data-testid="dashboard-stats-retry">
          <RotateCw aria-hidden className="h-4 w-4" />
          重试
        </Button>
      </div>
    );
  }

  const onlineRate = calcOnlineRate(data.onlineMachines, data.totalMachines);
  const onlineHint =
    onlineRate === null ? '尚未接入机器' : `共 ${formatNumber(data.totalMachines)} 台 · 在线率 ${onlineRate}%`;

  const hasCreditQuota = data.totalCredits > 0;
  const creditPercent = hasCreditQuota ? Math.round((data.usedCredits / data.totalCredits) * 100) : 0;
  const clampedCreditPercent = Math.min(100, Math.max(0, creditPercent));

  return (
    <div aria-busy={isRefetching || undefined} className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <KpiCard
        testId="stat-active-sessions"
        label="活跃会话"
        value={formatNumber(data.activeSessions)}
        hint={`共 ${formatNumber(data.totalSessions)} 个会话`}
      />
      <KpiCard
        testId="stat-online-machines"
        label="在线机器"
        value={formatNumber(data.onlineMachines)}
        hint={onlineHint}
      />
      <KpiCard
        testId="stat-total-users"
        label="总用户"
        value={formatNumber(data.totalUsers)}
        hint={`近 7 天新增 ${formatNumber(data.newUsers)} 人`}
      />
      <KpiCard
        testId="stat-used-credits"
        label="已用积分"
        value={formatNumber(data.usedCredits)}
        hint={`总积分 ${formatNumber(data.totalCredits)}`}
        footer={
          hasCreditQuota ? (
            <div className="flex items-center gap-2 pt-1">
              <Progress value={clampedCreditPercent} aria-label="积分使用率" className="h-1.5 flex-1" />
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                {`${creditPercent}%`}
              </span>
            </div>
          ) : null
        }
      />
    </div>
  );
}
