import { useQueryClient } from '@tanstack/react-query';
import { CloudIcon, RotateCw } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ErrorState } from '@/components/shared/ErrorState';
import { AppPage } from '@/components/shared/AppPage';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useListState } from '@/lib/use-list-state';
import { cn } from '@/lib/utils';
import { useCloudOverview, useCloudPricing, useCloudReconciliation, useCloudUsageList } from '../api';
import { CLOUD_PAGE_DESCRIPTION, CLOUD_RANGE_LABEL } from '../constants';
import { cloudPageParamsSchema } from '../schemas';
import {
  buildDailySeries,
  buildPlacementSegments,
  buildPrioritySummary,
  buildProviderRows,
  buildTierSegments,
  endReasonLabel,
  readByPlacement,
  resolveCloudRange,
} from '../utils';
import { CloudAccountsCard } from './CloudAccountsCard';
import { CloudDailyTrend } from './CloudDailyTrend';
import { CloudEndReasonChips } from './CloudEndReasonChips';
import { CloudPricingDialog } from './CloudPricingDialog';
import { CloudPriorityBars } from './CloudPriorityBars';
import { CloudProviderTable } from './CloudProviderTable';
import { CloudRangeTabs } from './CloudRangeTabs';
import { CloudReconciliationCard } from './CloudReconciliationCard';
import { CloudReconciliationDialog } from './CloudReconciliationDialog';
import { CloudSummaryCards } from './CloudSummaryCards';
import { CloudUsageDrawer } from './CloudUsageDrawer';
import { CloudUsageTable } from './CloudUsageTable';

export default function CloudPage() {
  const queryClient = useQueryClient();
  const [, setSearchParams] = useSearchParams();
  const [rawParams, setParams, reset] = useListState(cloudPageParamsSchema);
  // useListState 在 zod 3.25.x 下推断偏宽，局部 parse 收窄类型
  const params = cloudPageParamsSchema.parse(rawParams);

  const overview = useCloudOverview({
    from: params.range === 'custom' ? params.from : undefined,
    to: params.range === 'custom' ? params.to : undefined,
  });
  const pricing = useCloudPricing();
  const reconciliation = useCloudReconciliation();
  const usage = useCloudUsageList(params);

  const [editingKind, setEditingKind] = useState<string | null>(null);
  const [reconDialog, setReconDialog] = useState<{ open: boolean; initialKind?: string }>({ open: false });

  const rangeValue = resolveCloudRange(params.range, { from: params.from ?? '', to: params.to ?? '' }, new Date());
  const rangeLabel =
    params.range === 'custom' ? `${rangeValue.from} ~ ${rangeValue.to}` : CLOUD_RANGE_LABEL[params.range];

  const overviewData = overview.data;
  const pricingItems = useMemo(() => pricing.data?.items ?? [], [pricing.data]);
  const currency = overviewData?.byProviderKind[0]?.currency ?? pricingItems[0]?.currency ?? 'USD';
  const placementSegments = overviewData ? buildPlacementSegments(readByPlacement(overviewData)) : [];
  const tierSegments = overviewData ? buildTierSegments(overviewData.byTier) : [];
  const providerRows = useMemo(
    () => buildProviderRows(pricingItems, overviewData?.byProviderKind ?? []),
    [pricingItems, overviewData]
  );
  const dailySeries = overviewData ? buildDailySeries(overviewData.daily, rangeValue) : [];
  const displayNameOf = useCallback(
    (kind: string) => pricingItems.find((item) => item.providerKind === kind)?.displayName ?? kind,
    [pricingItems]
  );

  const isEmptyAll = Boolean(overviewData && overviewData.summary.sessions === 0 && usage.data?.total === 0);
  const hasUsageFilters = Boolean(params.userId || params.placement || params.endReason);
  const isRefreshing = overview.isFetching || usage.isFetching;

  const openDrawer = useCallback(
    (usageId: string) => {
      setSearchParams(
        (prev) => {
          prev.set('usage', usageId);
          return prev;
        },
        { replace: false }
      );
    },
    [setSearchParams]
  );
  const closeDrawer = useCallback(() => {
    setSearchParams((prev) => {
      prev.delete('usage');
      return prev;
    });
  }, [setSearchParams]);

  const drawerItem = usage.data?.items.find((item) => String(item.id) === params.usage) ?? null;

  const toggleFilter = (patch: { userId?: number; placement?: 'cloud_only' | 'auto'; endReason?: string }) => {
    const nextUserId = 'userId' in patch ? (params.userId === patch.userId ? undefined : patch.userId) : params.userId;
    const nextPlacement =
      'placement' in patch ? (params.placement === patch.placement ? undefined : patch.placement) : params.placement;
    const nextEndReason =
      'endReason' in patch ? (params.endReason === patch.endReason ? undefined : patch.endReason) : params.endReason;
    setParams({
      userId: nextUserId,
      placement: nextPlacement,
      endReason: nextEndReason as typeof params.endReason,
      page: 1,
    });
  };

  const handleRefresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['cloud'] });
  };

  return (
    <AppPage
      title="云端浏览器"
      description={CLOUD_PAGE_DESCRIPTION}
      actions={
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-8 w-8"
          aria-label="刷新"
          data-testid="cloud-refresh"
          disabled={isRefreshing}
          onClick={handleRefresh}
        >
          <RotateCw aria-hidden className={cn('h-4 w-4', isRefreshing && 'animate-spin')} />
        </Button>
      }
    >
      <CloudRangeTabs
        value={params.range}
        from={params.from ?? ''}
        to={params.to ?? ''}
        onChange={(patch) => setParams({ ...patch, page: 1 })}
      />

      {isEmptyAll ? (
        <Card data-testid="cloud-empty" className="mt-4">
          <CardContent className="py-10">
            <div className="mx-auto flex max-w-xl flex-col items-center gap-2 text-center">
              <CloudIcon aria-hidden className="h-10 w-10 text-muted-foreground" />
              <p className="text-base font-medium">还没有云端会话</p>
              <p className="text-sm text-muted-foreground">
                这一页展示云端浏览器的调度统计、费用与对账。云端是兜底容量：需要有机器以「云端网关」身份注册到管理端，
                且账号打开「允许使用云端浏览器」之后，本地容量不足时才会产生云端会话。
              </p>
              <Button type="button" variant="outline" size="sm" asChild className="mt-2">
                <Link to="/machines">去机器页查看网关</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {overview.error ? (
        <div className="mt-4" data-testid="cloud-overview-error">
          <ErrorState
            title="云端总览加载失败"
            message={overview.error.message}
            onRetry={() => void overview.refetch()}
          />
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <CloudSummaryCards
            summary={overviewData?.summary}
            currency={currency}
            isPending={overview.isPending}
            rangeLabel={rangeLabel}
          />

          <Card data-testid="cloud-priority">
            <CardContent className="space-y-4">
              <CloudPriorityBars
                title="按调度档位"
                segments={tierSegments}
                segmentColor={{ primary: 'bg-success', overflow: 'bg-info', fallback: 'bg-warning' }}
                testId="cloud-tier-bars"
              />
              {placementSegments.length > 0 ? (
                <CloudPriorityBars
                  title="按放置方式"
                  segments={placementSegments}
                  segmentColor={{ cloud_only: 'bg-info', auto: 'bg-warning' }}
                  activeValue={params.placement}
                  onSegmentClick={(value) => toggleFilter({ placement: value as 'cloud_only' | 'auto' })}
                  testId="cloud-placement-bars"
                />
              ) : null}
              <p className="text-sm text-muted-foreground" data-testid="cloud-priority-summary">
                {buildPrioritySummary(tierSegments, placementSegments)}
              </p>
            </CardContent>
          </Card>

          <CloudProviderTable rows={providerRows} rangeLabel={rangeLabel} onEditPricing={setEditingKind} />

          <Card>
            <CardContent>
              <CloudDailyTrend series={dailySeries} currency={currency} />
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <CloudAccountsCard
              accounts={overviewData?.byAccount}
              currency={currency}
              activeUserId={params.userId}
              onAccountClick={(userId) => toggleFilter({ userId })}
            />
            <div className="space-y-2">
              <p className="text-sm font-medium text-foreground">按结束原因</p>
              <CloudEndReasonChips
                reasons={overviewData?.byEndReason ?? []}
                activeReason={params.endReason}
                onReasonClick={(reason) => toggleFilter({ endReason: reason })}
                labelOf={endReasonLabel}
              />
            </div>
          </div>
        </div>
      )}

      <div className="mt-4">
        <CloudUsageTable
          items={usage.data?.items ?? []}
          total={usage.data?.total ?? 0}
          page={params.page}
          pageSize={params.pageSize}
          totalPages={usage.data?.totalPages ?? 1}
          currency={currency}
          isPending={usage.isPending}
          isRefetching={usage.isFetching && !usage.isPending}
          error={usage.error ?? null}
          hasFilters={hasUsageFilters}
          onRetry={() => void usage.refetch()}
          onResetFilters={reset}
          onPageChange={(page) => setParams({ page })}
          onPageSizeChange={(pageSize) =>
            setParams({ pageSize: cloudPageParamsSchema.shape.pageSize.parse(pageSize), page: 1 })
          }
          onRowClick={(item) => openDrawer(String(item.id))}
        />
      </div>

      <div className="mt-4">
        <CloudReconciliationCard
          items={reconciliation.data?.items}
          isPending={reconciliation.isPending}
          error={reconciliation.error ?? null}
          currency={currency}
          onRetry={() => void reconciliation.refetch()}
          onOpenEntry={(providerKind) => setReconDialog({ open: true, initialKind: providerKind })}
          displayNameOf={displayNameOf}
        />
      </div>

      {editingKind ? (
        <CloudPricingDialog
          key={editingKind}
          pricing={pricingItems.find((item) => item.providerKind === editingKind) ?? null}
          onClose={() => setEditingKind(null)}
        />
      ) : null}

      {reconDialog.open ? (
        <CloudReconciliationDialog
          pricing={pricingItems}
          initialKind={reconDialog.initialKind}
          onClose={() => setReconDialog({ open: false })}
        />
      ) : null}

      <CloudUsageDrawer item={params.usage ? drawerItem : null} onClose={closeDrawer} />
    </AppPage>
  );
}
