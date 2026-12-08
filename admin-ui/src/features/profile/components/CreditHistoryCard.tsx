import { ChevronRight, Coins } from 'lucide-react';
import { Link } from 'react-router-dom';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateTime, formatNumber } from '@/lib/format';
import { creditTypeView } from '@/lib/status-labels';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import { CREDIT_HISTORY_LIMIT } from '../constants';
import type { MyCreditItem } from '../types';
import { getCreditSign } from '../utils';

type CreditHistoryCardProps = {
  items: MyCreditItem[] | undefined;
  isAdmin: boolean;
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
};

export function CreditHistoryCard({ items, isAdmin, isPending, isError, onRetry }: CreditHistoryCardProps) {
  const showSkeleton = useDelayedPending(isPending);
  const rows = (items ?? []).slice(0, CREDIT_HISTORY_LIMIT);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="text-base">最近积分流水</CardTitle>
        {isAdmin ? (
          <Link
            to="/credits"
            data-testid="profile-credits-all"
            className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
          >
            查看全部积分明细
            <ChevronRight aria-hidden className="h-3.5 w-3.5" />
          </Link>
        ) : null}
      </CardHeader>
      <CardContent>
        {isError ? (
          <ErrorState title="积分流水加载失败" onRetry={onRetry} compact testId="profile-credits-history-error" />
        ) : showSkeleton ? (
          <div className="space-y-2.5">
            {Array.from({ length: 5 }, (_, idx) => (
              <Skeleton key={idx} className="h-9 w-full" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <EmptyState icon={Coins} title="暂无积分流水" testId="profile-credits-history-empty" />
        ) : (
          <div className="overflow-x-auto">
            <Table data-testid="profile-credits-history">
              <TableHeader>
                <TableRow>
                  <TableHead>时间</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead className="text-right">金额</TableHead>
                  <TableHead className="hidden text-right md:table-cell">余额</TableHead>
                  <TableHead className="hidden md:table-cell">说明</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const typeView = creditTypeView(row.action);
                  const sign = getCreditSign(row.action);
                  return (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap text-xs tabular-nums">
                        {formatDateTime(row.created_at)}
                      </TableCell>
                      <TableCell>
                        <StatusBadge tone={typeView.tone}>{typeView.label}</StatusBadge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right font-medium tabular-nums">
                        {`${sign}${formatNumber(row.amount)}`}
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap text-right tabular-nums md:table-cell">
                        {formatNumber(row.balance_after)}
                      </TableCell>
                      <TableCell className="hidden max-w-[200px] truncate text-muted-foreground md:table-cell">
                        {row.description ?? '—'}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
