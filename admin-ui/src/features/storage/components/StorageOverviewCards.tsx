import { CircleAlert } from 'lucide-react';
import { StatCard } from '@/components/shared/StatCard';
import { formatBytes, formatNumber } from '@/lib/format';
import type { StorageSystemStats } from '../types';

export type StorageOverviewCardsProps = {
  stats: StorageSystemStats | undefined;
  isPending: boolean;
  error: Error | null;
  offlineMachines: number;
  /** 在线但这次没统计到的机器数（旧版机器端回 UNIMPLEMENTED 或响应超时）；两个接口取较大值 */
  failedMachines: number;
  isRefreshing: boolean;
  onRetryOverview: () => void;
  onRefreshAll: () => void;
};

type CardSpec = {
  kind: 'total' | 'uploads' | 'screenshots' | 'temp' | 'user';
  label: string;
  value: string;
  hint?: string;
  spanMobileFull?: boolean;
};

export function StorageOverviewCards({
  stats,
  isPending,
  error,
  offlineMachines,
  failedMachines,
  isRefreshing,
  onRetryOverview,
  onRefreshAll,
}: StorageOverviewCardsProps) {
  const showValue = !error && stats !== undefined;
  const totalUsersText = showValue ? formatNumber(stats.totalUsers) : null;

  const cards: CardSpec[] = [
    {
      kind: 'total',
      label: '总占用',
      value: showValue ? formatBytes(stats.totalStorageSize) : '—',
      hint: totalUsersText !== null ? `${totalUsersText} 个用户有数据` : undefined,
      spanMobileFull: true,
    },
    {
      kind: 'uploads',
      label: '上传文件',
      value: showValue ? formatBytes(stats.uploadsSize) : '—',
    },
    {
      kind: 'screenshots',
      label: '截图',
      value: showValue ? formatBytes(stats.screenshotsSize) : '—',
    },
    {
      kind: 'temp',
      label: '临时文件',
      value: showValue ? formatBytes(stats.tempSize) : '—',
    },
    {
      kind: 'user',
      label: '用户数据',
      value: showValue ? formatBytes(stats.userStorageSize) : '—',
      hint: totalUsersText !== null ? `共 ${totalUsersText} 个用户` : undefined,
    },
  ];

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <div data-testid="storage-overview" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          {cards.map((card) => (
            // 等高由 StatCard 自带的 h-full 负责，这里只管占几列
            <div
              key={card.kind}
              data-testid="storage-card"
              data-kind={card.kind}
              className={card.spanMobileFull ? 'col-span-2 md:col-span-1' : undefined}
            >
              <StatCard label={card.label} value={card.value} hint={card.hint} loading={isPending} />
            </div>
          ))}
        </div>

        {error ? (
          <div
            data-testid="storage-overview-error"
            className="flex items-center justify-end gap-2 text-xs text-destructive-text"
          >
            <CircleAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
            <span>概览加载失败</span>
            <button type="button" onClick={onRetryOverview} className="font-medium text-info-text hover:underline">
              重试
            </button>
          </div>
        ) : null}
      </div>

      {offlineMachines > 0 ? (
        <div
          data-testid="storage-offline-note"
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-sm text-foreground"
        >
          <span className="inline-flex items-center gap-2">
            <CircleAlert aria-hidden className="h-4 w-4 shrink-0 text-warning-text" />
            <span>{offlineMachines} 台机器不在线，下面的数字不含它们的占用</span>
          </span>
          <button
            type="button"
            data-testid="storage-offline-retry"
            disabled={isRefreshing}
            onClick={onRefreshAll}
            className="text-sm font-medium text-info-text hover:underline disabled:pointer-events-none disabled:opacity-50"
          >
            刷新
          </button>
        </div>
      ) : null}

      {failedMachines > 0 ? (
        <div
          data-testid="storage-failed-note"
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-sm text-foreground"
        >
          <span className="inline-flex items-center gap-2">
            <CircleAlert aria-hidden className="h-4 w-4 shrink-0 text-warning-text" />
            <span>{failedMachines} 台机器在线但没能统计到（机器端版本过旧或响应超时），下面的数字不含它们的占用</span>
          </span>
        </div>
      ) : null}
    </div>
  );
}
