import { CopyButton } from '@/components/shared/CopyButton';
import { DetailDrawer } from '@/components/shared/DetailDrawer';
import { KeyValueList } from '@/components/shared/KeyValueList';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { formatDateTime, formatNumber, shortId } from '@/lib/format';
import { machineTierView } from '@/lib/status-labels';
import type { CloudUsageItem } from '../types';
import { endReasonLabel, formatCloudDuration, formatCloudMoney, formatRunningDuration, placementLabel } from '../utils';

export type CloudUsageDrawerProps = {
  item: CloudUsageItem | null;
  onClose: () => void;
};

/** ⑥ 明细抽屉：三组字段——这是谁在用 / 跑了多久 / 按什么价算的 */
export function CloudUsageDrawer({ item, onClose }: CloudUsageDrawerProps) {
  return (
    <DetailDrawer
      open={item !== null}
      onClose={onClose}
      title="流水明细"
      description={item ? shortId(item.sessionId) : undefined}
      testId="cloud-usage-drawer"
    >
      {item === null ? (
        <p className="text-sm text-muted-foreground">记录不在当前列表里，可能已被筛选或翻页移出，请从列表重新打开</p>
      ) : (
        <div className="space-y-6" data-testid="cloud-usage-drawer-body">
          <section className="space-y-2">
            <h3 className="text-sm font-medium text-foreground">这是谁在用</h3>
            <KeyValueList
              testId="cloud-usage-drawer-who"
              items={[
                {
                  label: '会话 id',
                  value: (
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="break-all font-mono text-xs">{item.sessionId}</span>
                      <CopyButton value={item.sessionId} label="复制会话 id" testId="cloud-usage-copy-session" />
                    </span>
                  ),
                },
                { label: '账号', value: item.username ?? `用户 ${item.userId}` },
                { label: '机器', value: item.machineHostname ?? item.machineId ?? '—' },
                {
                  label: '档位',
                  value: (() => {
                    const view = machineTierView(item.schedulingTier);
                    return <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;
                  })(),
                },
                { label: '放置方式', value: placementLabel(item.placement) },
              ]}
            />
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-medium text-foreground">跑了多久</h3>
            <KeyValueList
              testId="cloud-usage-drawer-when"
              items={[
                {
                  label: '厂商会话 id',
                  value: (
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="break-all font-mono text-xs">{item.providerSessionId ?? '—'}</span>
                      {item.providerSessionId ? (
                        <CopyButton value={item.providerSessionId} label="复制厂商会话 id" />
                      ) : null}
                    </span>
                  ),
                },
                { label: '开始', value: formatDateTime(item.startedAt) },
                { label: '结束', value: item.endedAt === null ? '在跑' : formatDateTime(item.endedAt) },
                {
                  label: '时长',
                  value:
                    item.endedAt === null
                      ? formatRunningDuration(item.durationSeconds)
                      : formatCloudDuration(item.durationSeconds),
                },
                { label: '结束原因', value: endReasonLabel(item.endReason) },
              ]}
            />
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-medium text-foreground">按什么价算的</h3>
            <KeyValueList
              testId="cloud-usage-drawer-pricing"
              items={[
                {
                  label: '单价（价目快照）',
                  value: `${formatCloudMoney(item.unitPricePerHour, item.currency)} / 小时`,
                },
                { label: '币种', value: item.currency },
                { label: '计费粒度', value: `${formatNumber(item.billingIncrementSeconds)} 秒` },
                {
                  label: '每日免费额度',
                  value: item.freeDailySeconds === null ? '没有' : `${formatNumber(item.freeDailySeconds)} 秒`,
                },
                {
                  label: '每月免费额度',
                  value: item.freeMonthlySeconds === null ? '没有' : `${formatNumber(item.freeMonthlySeconds)} 秒`,
                },
                { label: '计费秒', value: `${formatNumber(item.billableSeconds)} 秒` },
                { label: '全价估算', value: formatCloudMoney(item.estimatedCost, item.currency) },
                { label: '免费额度抵扣', value: `${formatNumber(item.freeQuotaSeconds)} 秒` },
                { label: '实付估算', value: formatCloudMoney(item.chargedCost, item.currency) },
              ]}
            />
            <p className="text-xs text-muted-foreground">价目是会话启动时定格的快照；之后修改价目不影响已有流水</p>
          </section>
        </div>
      )}
    </DetailDrawer>
  );
}
