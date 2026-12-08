import { Coins, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { CopyButton } from '@/components/shared/CopyButton';
import { ErrorState } from '@/components/shared/ErrorState';
import { KeyValueList } from '@/components/shared/KeyValueList';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime, formatDuration, formatNumber } from '@/lib/format';
import type { UserDetail, UserSessionStats, UserTarget } from '../types';

export type UserDrawerHeaderProps = {
  detail: UserDetail;
  stats: UserSessionStats | undefined;
  statsPending: boolean;
  statsError: Error | null;
  onRetryStats: () => void;
  onRecharge: (user: { id: number; username: string; credits: number }) => void;
  onEdit: (user: UserTarget) => void;
  onResetKey: () => void;
  onDelete: () => void;
};

export function UserDrawerHeader({
  detail,
  stats,
  statsPending,
  statsError,
  onRetryStats,
  onRecharge,
  onEdit,
  onResetKey,
  onDelete,
}: UserDrawerHeaderProps) {
  return (
    <>
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-foreground">基本信息</h3>
        <KeyValueList
          items={[
            {
              label: 'ID',
              value: (
                <span className="inline-flex items-center gap-1 font-mono">
                  <span data-testid="user-drawer-id">{detail.id}</span>
                  <CopyButton value={String(detail.id)} />
                </span>
              ),
            },
            { label: '用户名', value: detail.username },
            { label: '邮箱', value: detail.email ?? '未设置' },
            { label: '创建时间', value: formatDateTime(detail.created_at) },
            { label: 'Webhook URL', value: detail.webhook_url ?? '未设置' },
          ]}
        />
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-foreground">使用统计</h3>
        {statsPending ? (
          <div className="grid grid-cols-3 gap-2">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : statsError || !stats ? (
          <ErrorState
            title="使用统计加载失败"
            message="使用统计加载失败"
            onRetry={onRetryStats}
            compact
            testId="user-drawer-stats-error"
          />
        ) : (
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg border bg-card p-3">
              <p className="text-xs text-muted-foreground">会话总数</p>
              <p
                data-testid="user-drawer-stat-sessions"
                className="mt-1 font-mono text-base font-semibold tabular-nums text-foreground"
              >
                {formatNumber(stats.total_sessions)}
              </p>
            </div>
            <div className="rounded-lg border bg-card p-3">
              <p className="text-xs text-muted-foreground">累计时长</p>
              <p
                data-testid="user-drawer-stat-duration"
                className="mt-1 text-base font-semibold tabular-nums text-foreground"
              >
                {formatDuration(stats.total_duration)}
              </p>
            </div>
            <div className="rounded-lg border bg-card p-3">
              <p className="text-xs text-muted-foreground">已用积分</p>
              <p
                data-testid="user-drawer-stat-credits"
                className="mt-1 font-mono text-base font-semibold tabular-nums text-foreground"
              >
                {formatNumber(stats.total_credits_used)}
              </p>
            </div>
          </div>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="user-drawer-recharge"
          onClick={() => onRecharge({ id: detail.id, username: detail.username, credits: detail.credits })}
        >
          <Coins aria-hidden className="h-3.5 w-3.5" />
          充值
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="user-drawer-edit"
          onClick={() => onEdit({ id: detail.id, username: detail.username })}
        >
          <Pencil aria-hidden className="h-3.5 w-3.5" />
          编辑
        </Button>
        <Button type="button" variant="outline" size="sm" data-testid="user-drawer-reset-key" onClick={onResetKey}>
          <RotateCcw aria-hidden className="h-3.5 w-3.5" />
          重置 API Key
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          data-testid="user-drawer-delete"
          disabled={detail.role === 'admin'}
          onClick={onDelete}
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          删除用户
        </Button>
      </div>
    </>
  );
}
