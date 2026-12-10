import { formatNumber } from '@/lib/format';
import { formatCloudDuration, formatCloudMoney } from '../utils';
import type { CloudOverview } from '../types';

export type CloudDailyTrendProps = {
  series: CloudOverview['daily'];
  currency: string;
};

/** ④ 按天趋势：CSS 条形（不引图表库）；没有数据的天显示 0；悬停和键盘聚焦都能看到数值 */
export function CloudDailyTrend({ series, currency }: CloudDailyTrendProps) {
  const maxSessions = Math.max(1, ...series.map((item) => item.sessions));
  return (
    <div data-testid="cloud-daily-trend" className="space-y-2">
      <p className="text-sm font-medium text-foreground">按天趋势</p>
      {series.length === 0 ? (
        <p className="text-sm text-muted-foreground">区间内没有数据</p>
      ) : (
        <ul className="flex h-28 items-end gap-1" aria-label="每天的云端会话数与时长">
          {series.map((day) => {
            const heightPercent = Math.round((day.sessions / maxSessions) * 100);
            const label = `${day.date}：${formatNumber(day.sessions)} 个会话，${formatCloudDuration(day.seconds)}，估算 ${formatCloudMoney(day.estimatedCost, currency)}`;
            return (
              <li
                key={day.date}
                className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end"
              >
                <span
                  aria-hidden
                  className="pointer-events-none absolute bottom-full z-10 mb-1 hidden max-w-40 truncate rounded bg-foreground px-1.5 py-0.5 text-xs text-background group-hover:block group-focus-within:block"
                >
                  {label}
                </span>
                <button
                  type="button"
                  aria-label={label}
                  title={label}
                  className="flex h-full w-full min-w-0 flex-col items-center justify-end rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span
                    aria-hidden
                    className={`w-full max-w-6 rounded-t ${day.sessions > 0 ? 'bg-primary/80 group-hover:bg-primary' : 'bg-muted'}`}
                    style={{ height: `${Math.max(day.sessions > 0 ? 8 : 2, heightPercent)}%` }}
                  />
                </button>
                <span aria-hidden className="mt-1 text-[10px] leading-3 text-muted-foreground">
                  {day.date.slice(8)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
