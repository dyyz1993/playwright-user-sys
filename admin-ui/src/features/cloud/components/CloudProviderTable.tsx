import { CircleAlert, SquareArrowOutUpRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatNumber } from '@/lib/format';
import {
  buildQuotaView,
  formatCloudDuration,
  formatCloudMoney,
  formatQuotaResetHour,
  isPricingMissing,
} from '../utils';
import type { CloudProviderRow } from '../types';

export type CloudProviderTableProps = {
  rows: CloudProviderRow[];
  rangeLabel: string;
  onEditPricing: (providerKind: string) => void;
};

function QuotaCell({ row }: { row: CloudProviderRow }) {
  const pricing = row.pricing;
  if (!pricing) {
    return <span className="text-sm text-muted-foreground">—</span>;
  }
  const view = buildQuotaView(
    row.stat?.todayBillableSeconds ?? 0,
    pricing.freeDailySeconds,
    pricing.dailyBudgetSeconds
  );
  if (view.kind === 'unlimited') {
    return (
      <span className="text-sm text-muted-foreground">
        不限
        <span className="ml-1 text-xs">（{formatQuotaResetHour(pricing.quotaResetHourUtc)}）</span>
      </span>
    );
  }
  if (view.kind === 'none') {
    return <span className="text-sm text-muted-foreground">{view.text}</span>;
  }
  const over = view.kind === 'over';
  return (
    <div className="min-w-40 space-y-1">
      <div className="flex items-center gap-2">
        <Progress
          value={view.percent}
          aria-label={`今日额度：${view.text}`}
          className={`h-1.5 flex-1 ${over ? '[&>[data-slot=progress-indicator]]:bg-destructive' : ''}`}
        />
        <span
          className={`shrink-0 font-mono text-xs tabular-nums ${over ? 'text-destructive-text' : 'text-muted-foreground'}`}
        >
          {view.percent}%
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {view.text} · {formatQuotaResetHour(pricing.quotaResetHourUtc)}
      </p>
    </div>
  );
}

/** ③ provider 表：价目 + 区间用量 + 今日额度进度；没配价目的一眼能看出来 */
export function CloudProviderTable({ rows, rangeLabel, onEditPricing }: CloudProviderTableProps) {
  return (
    <div data-testid="cloud-provider-table" className="overflow-x-auto rounded-lg border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>厂商</TableHead>
            <TableHead className="hidden md:table-cell">单价</TableHead>
            <TableHead className="hidden md:table-cell">计费粒度</TableHead>
            <TableHead className="text-right">{rangeLabel}会话</TableHead>
            <TableHead className="hidden lg:table-cell text-right">{rangeLabel}时长</TableHead>
            <TableHead className="text-right">{rangeLabel}费用</TableHead>
            <TableHead className="hidden lg:table-cell text-right">免费抵扣</TableHead>
            <TableHead className="min-w-44">今日额度</TableHead>
            <TableHead className="hidden md:table-cell">出处</TableHead>
            <TableHead className="w-24 text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const noPricing = !row.pricing || isPricingMissing(row.pricing);
            return (
              <TableRow key={row.providerKind} data-row-id={row.providerKind}>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">{row.displayName}</span>
                    <span className="font-mono text-xs text-muted-foreground">{row.providerKind}</span>
                    {noPricing ? (
                      <StatusBadge tone="warning" testId="cloud-pricing-missing">
                        未配价目
                      </StatusBadge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="hidden md:table-cell whitespace-nowrap tabular-nums">
                  {row.pricing ? <>{formatCloudMoney(row.pricing.pricePerHour, row.pricing.currency)} / 小时</> : '—'}
                </TableCell>
                <TableCell className="hidden md:table-cell whitespace-nowrap tabular-nums">
                  {row.pricing ? `${formatNumber(row.pricing.billingIncrementSeconds)} 秒` : '—'}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(row.stat?.sessions ?? 0)}</TableCell>
                <TableCell className="hidden lg:table-cell text-right whitespace-nowrap tabular-nums">
                  {formatCloudDuration(row.stat?.seconds ?? 0)}
                </TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">
                  {row.stat ? formatCloudMoney(row.stat.estimatedCost, row.stat.currency) : '—'}
                </TableCell>
                <TableCell className="hidden lg:table-cell text-right whitespace-nowrap tabular-nums">
                  {row.stat ? `${formatNumber(row.stat.freeQuotaSeconds)} 秒` : '—'}
                </TableCell>
                <TableCell>
                  <QuotaCell row={row} />
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  {row.pricing?.sourceUrl ? (
                    <a
                      href={row.pricing.sourceUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 text-info-text hover:underline"
                      aria-label={`打开 ${row.displayName} 的价目出处`}
                    >
                      <SquareArrowOutUpRight aria-hidden className="h-3.5 w-3.5" />
                      收费标准
                    </a>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2"
                    data-testid={`cloud-pricing-edit-${row.providerKind}`}
                    onClick={() => onEditPricing(row.providerKind)}
                  >
                    编辑价目
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {rows.length === 0 ? (
        <div className="flex items-center gap-2 px-3 py-6 text-sm text-muted-foreground">
          <CircleAlert aria-hidden className="h-4 w-4" />
          还没有配置任何云端厂商价目
        </div>
      ) : null}
    </div>
  );
}
