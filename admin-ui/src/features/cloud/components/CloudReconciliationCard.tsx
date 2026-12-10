import { CircleCheck, CircleMinus, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateTime, formatNumber } from '@/lib/format';
import type { CloudReconciliationItem } from '../types';
import { formatCloudMoney, formatCostDifference } from '../utils';

export type CloudReconciliationCardProps = {
  items: CloudReconciliationItem[] | undefined;
  isPending: boolean;
  error: Error | null;
  currency: string;
  onRetry: () => void;
  onOpenEntry: (providerKind?: string) => void;
  displayNameOf: (providerKind: string) => string;
};

function DifferenceCell({
  secondsDiff,
  costDiff,
  currency,
}: {
  secondsDiff: number | null;
  costDiff: string | null;
  currency: string;
}) {
  if (secondsDiff === null && costDiff === null) {
    return <span className="text-muted-foreground">厂商侧没有数字</span>;
  }
  const secondsMatch = secondsDiff === null || secondsDiff === 0;
  const costMatch = costDiff === null || costDiff === formatCloudMoney(0, currency);
  const matched = secondsMatch && costMatch;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
      {matched ? (
        <CircleCheck aria-hidden className="h-3.5 w-3.5 text-success" />
      ) : (
        <CircleMinus aria-hidden className="h-3.5 w-3.5 text-warning" />
      )}
      <span>
        {secondsDiff === null ? '—' : `${formatNumber(secondsDiff)} 秒`}
        {costDiff !== null ? ` / ${costDiff}` : ''}
      </span>
    </span>
  );
}

/** ⑧ 对账表：差额 = 我们记的 − 厂商认的（秒数用接口的，费用只做一次减法）；一致打勾 */
export function CloudReconciliationCard({
  items,
  isPending,
  error,
  currency,
  onRetry,
  onOpenEntry,
  displayNameOf,
}: CloudReconciliationCardProps) {
  const rows = items ?? [];
  return (
    <div data-testid="cloud-reconciliation" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-foreground">对账</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="cloud-reconciliation-open"
          onClick={() => onOpenEntry()}
        >
          录入对账
        </Button>
      </div>
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="cloud-reconciliation-note">
        <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        我们这边的秒数 /
        费用由服务端按流水自动算出；部分厂商没有用量接口（如按免费档使用），需要人工从厂商后台抄数录入，以后接了有用量接口的厂商可以自动化
      </p>
      {error ? (
        <div className="rounded-lg border bg-card px-3 py-4 text-sm" data-testid="cloud-reconciliation-error">
          对账记录加载失败
          <Button type="button" variant="outline" size="sm" className="ml-2" onClick={onRetry}>
            重试
          </Button>
        </div>
      ) : isPending ? (
        <div className="rounded-lg border bg-card px-3 py-4 text-sm text-muted-foreground">加载中…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-lg border bg-card px-3 py-4 text-sm text-muted-foreground">
          还没有对账记录；从厂商后台抄数后点「录入对账」
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>对账期</TableHead>
                <TableHead>厂商</TableHead>
                <TableHead className="text-right">我们记的</TableHead>
                <TableHead className="text-right">厂商认的</TableHead>
                <TableHead>差额</TableHead>
                <TableHead className="hidden md:table-cell">备注</TableHead>
                <TableHead className="hidden md:table-cell">录入</TableHead>
                <TableHead className="w-20 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const secondsDiff =
                  row.differenceSeconds ?? (row.reportedSeconds === null ? null : row.ourSeconds - row.reportedSeconds);
                const costDiff = formatCostDifference(row.ourCost, row.reportedCost, currency);
                return (
                  <TableRow key={row.id} data-row-id={String(row.id)}>
                    <TableCell className="whitespace-nowrap font-mono text-xs">{row.period}</TableCell>
                    <TableCell className="whitespace-nowrap">{displayNameOf(row.providerKind)}</TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">
                      {formatNumber(row.ourSeconds)} 秒 / {formatCloudMoney(row.ourCost, currency)}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">
                      {row.reportedSeconds === null ? '—' : `${formatNumber(row.reportedSeconds)} 秒`} /{' '}
                      {row.reportedCost === null ? '—' : formatCloudMoney(row.reportedCost, currency)}
                    </TableCell>
                    <TableCell>
                      <DifferenceCell secondsDiff={secondsDiff} costDiff={costDiff} currency={currency} />
                    </TableCell>
                    <TableCell className="hidden md:table-cell max-w-40 truncate">{row.note ?? '—'}</TableCell>
                    <TableCell className="hidden md:table-cell whitespace-nowrap text-xs text-muted-foreground">
                      {row.enteredBy === null ? '—' : `#${row.enteredBy}`}
                      <span className="ml-1">{formatDateTime(row.updatedAt)}</span>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2"
                        data-testid={`cloud-reconciliation-update-${row.providerKind}`}
                        onClick={() => onOpenEntry(row.providerKind)}
                      >
                        更新
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
