import { StatCard } from '@/components/shared/StatCard';
import { formatNumber } from '@/lib/format';
import type { CloudSummary } from '../types';
import { formatCloudDuration, formatCloudMoney } from '../utils';

export type CloudSummaryCardsProps = {
  summary: CloudSummary | undefined;
  currency: string;
  isPending: boolean;
  /** 区间文字（副标题写明区间），如「近 7 天」 */
  rangeLabel: string;
};

/** ① 四张汇总卡：云端会话数（在跑 N）/ 运行时长 / 估算费用（免费额度抵扣 N 秒）/ 实付估算 */
export function CloudSummaryCards({ summary, currency, isPending, rangeLabel }: CloudSummaryCardsProps) {
  const loading = isPending || summary === undefined;
  return (
    <div data-testid="cloud-summary-cards" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatCard
        label="云端会话数"
        value={loading ? undefined : formatNumber(summary.sessions)}
        loading={loading}
        hint={loading ? undefined : `${rangeLabel} · 在跑 ${formatNumber(summary.activeSessions)}`}
        testId="cloud-card-sessions"
      />
      <StatCard
        label="运行时长"
        value={loading ? undefined : formatCloudDuration(summary.totalSeconds)}
        loading={loading}
        hint={loading ? undefined : rangeLabel}
        testId="cloud-card-seconds"
      />
      <StatCard
        label="估算费用（全价）"
        value={loading ? undefined : formatCloudMoney(summary.estimatedCost, currency)}
        loading={loading}
        hint={loading ? undefined : `${rangeLabel} · 免费额度抵扣 ${formatNumber(summary.freeQuotaSeconds)} 秒`}
        testId="cloud-card-cost"
      />
      <StatCard
        label="实付估算"
        value={loading ? undefined : formatCloudMoney(summary.chargedCost, currency)}
        loading={loading}
        hint={loading ? undefined : `${rangeLabel} · 抵扣免费额度之后`}
        testId="cloud-card-charged"
      />
    </div>
  );
}
