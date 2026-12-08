import { useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useRuntimeConfig } from '@/api/queries';
import { AppPage } from '@/components/shared/AppPage';
import type { SortState } from '@/components/shared/DataTable';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { loadSetting, saveSetting } from '@/lib/storage';
import { useListState } from '@/lib/use-list-state';
import { cn } from '@/lib/utils';
import { useMachineOptions, useSessionList, useSessionStats } from '../api';
import { AUTO_REFRESH_STORAGE_KEY } from '../constants';
import { sessionListParamsSchema, type SessionListParams } from '../schemas';
import type { SessionItem } from '../types';
import { canPollSessions, isSessionActive, sessionPollInterval } from '../utils';
import { SessionBatchBar } from './SessionBatchBar';
import { SessionDetailDrawer } from './SessionDetailDrawer';
import { SessionEndDialog } from './SessionEndDialog';
import { SessionFilterBar } from './SessionFilterBar';
import { SessionStatsCards } from './SessionStatsCards';
import { SessionsTable } from './SessionsTable';

function loadAutoRefresh(): boolean {
  return loadSetting(AUTO_REFRESH_STORAGE_KEY) !== 'false';
}

export default function SessionsPage() {
  const [rawParams, setParams, reset] = useListState(sessionListParamsSchema);
  // useListState 的 S 约束为 ZodObject<ZodRawShape>，在 zod 3.25.x 上对 z.infer<S> 的返回类型会退化为通用字典；
  // 用 schema.parse 保持完全类型安全，同时不改共享层 lib/use-list-state.ts。
  const params: SessionListParams = sessionListParamsSchema.parse(rawParams);
  const [, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const config = useRuntimeConfig();
  const machines = useMachineOptions();

  const [autoRefresh, setAutoRefresh] = useState<boolean>(loadAutoRefresh);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [endTarget, setEndTarget] = useState<SessionItem | null>(null);
  const [mutationPending, setMutationPending] = useState(false);

  // 先用缓存里的最近状态推导出本轮 pollInterval，传给 stats 和 list（两路保持同节奏）
  const [cachedPoll, setCachedPoll] = useState<{ statsActive: boolean; listHasActive: boolean; hasError: boolean }>({
    statsActive: false,
    listHasActive: false,
    hasError: false,
  });

  const pollInterval: number | false = canPollSessions({
    autoRefresh,
    mutationPending,
    hasError: cachedPoll.hasError,
  })
    ? sessionPollInterval({ statsActive: cachedPoll.statsActive, listHasActive: cachedPoll.listHasActive })
    : false;

  const stats = useSessionStats(params, pollInterval);
  const list = useSessionList(params, pollInterval);

  const items = list.data?.items ?? [];
  const meta = list.data
    ? {
        total: list.data.total,
        page: list.data.page,
        limit: list.data.limit,
        totalPages: list.data.totalPages,
      }
    : undefined;

  const statsActive = (stats.data?.active ?? 0) > 0;
  const listHasActive = items.some((row) => isSessionActive(row.status));
  const hasQueryError = Boolean(stats.error || list.error);

  if (
    cachedPoll.statsActive !== statsActive ||
    cachedPoll.listHasActive !== listHasActive ||
    cachedPoll.hasError !== hasQueryError
  ) {
    setCachedPoll({ statsActive, listHasActive, hasError: hasQueryError });
  }

  // 页码越界保护：total > 0 且本页无数据时自动 replace 回到最后一页（AC-sessions-13）
  const isPageOverflow = Boolean(
    !list.isPending &&
      !list.error &&
      list.data &&
      items.length === 0 &&
      list.data.total > 0 &&
      params.page > list.data.totalPages
  );
  const overflowTargetPage = isPageOverflow && list.data ? Math.max(1, list.data.totalPages) : null;

  useEffect(() => {
    if (overflowTargetPage !== null) {
      setParams({ page: overflowTargetPage });
    }
  }, [overflowTargetPage, setParams]);

  // 轮询刷新后只保留当前页仍然存在的勾选行
  const visibleRowIds = new Set(items.map((item) => item.id));
  const effectiveSelectedIds = selectedIds.filter((id) => visibleRowIds.has(id));
  const selectedRows = items.filter((item) => effectiveSelectedIds.includes(item.id));

  const hasFilter = Boolean(
    params.q ||
      params.machine ||
      params.status ||
      params.userId ||
      params.dateRange !== 'all' ||
      params.startDate ||
      params.endDate
  );

  const handlePatchParams = (patch: Partial<SessionListParams>) => {
    setSelectedIds([]);
    setParams(patch);
  };

  const handleResetFilters = () => {
    setSelectedIds([]);
    reset();
  };

  const handleToggleAutoRefresh = (checked: boolean) => {
    setAutoRefresh(checked);
    saveSetting(AUTO_REFRESH_STORAGE_KEY, String(checked));
    if (checked) {
      void queryClient.invalidateQueries({ queryKey: ['sessions', 'stats'] });
      void queryClient.invalidateQueries({ queryKey: ['sessions', 'list'] });
    }
  };

  const handleManualRefresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['sessions'] });
  };

  const handleOpenDetail = (session: SessionItem) => {
    setSearchParams(
      (prev) => {
        prev.set('session', session.id);
        return prev;
      },
      { replace: false }
    );
  };

  const handleSortChange = (next: SortState) => {
    setSelectedIds([]);
    if (!next) {
      // 列表接口始终带排序；第三次点击表头视为反转当前方向（B1.6 第 11 条）
      setParams({ order: params.order === 'desc' ? 'asc' : 'desc', page: 1 });
      return;
    }
    const validField = sessionListParamsSchema.shape.sort.parse(next.field);
    setParams({ sort: validField, order: next.order, page: 1 });
  };

  const isRefreshing = stats.isFetching || list.isFetching;
  const updatedTimeText = list.dataUpdatedAt > 0 ? format(new Date(list.dataUpdatedAt), 'HH:mm:ss') : null;

  return (
    <TooltipProvider>
      <AppPage
        title="会话管理"
        description="查看所有用户的浏览器会话，按用户、状态和时间筛选"
        actions={
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Switch
                id="session-auto-refresh"
                checked={autoRefresh}
                onCheckedChange={handleToggleAutoRefresh}
                data-testid="session-auto-refresh"
              />
              <Label htmlFor="session-auto-refresh" className="cursor-pointer text-sm font-normal">
                自动刷新
              </Label>
            </div>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-8 w-8"
                  aria-label="刷新"
                  disabled={isRefreshing}
                  data-testid="session-refresh"
                  onClick={handleManualRefresh}
                >
                  <RefreshCw aria-hidden className={cn('h-4 w-4', isRefreshing && 'animate-spin')} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>刷新</TooltipContent>
            </Tooltip>

            {updatedTimeText ? (
              <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">
                更新于 {updatedTimeText}
              </span>
            ) : null}
          </div>
        }
      >
        <SessionStatsCards
          stats={stats.data}
          isPending={stats.isPending}
          error={stats.error}
          onRetry={() => void stats.refetch()}
          dateRange={params.dateRange}
          startDate={params.startDate}
          endDate={params.endDate}
        />

        <SessionFilterBar
          params={params}
          machines={machines.data ?? []}
          hasFilter={hasFilter}
          onPatch={handlePatchParams}
          onReset={handleResetFilters}
        />

        <SessionBatchBar
          sessions={selectedRows}
          onClear={() => setSelectedIds([])}
          onPendingChange={setMutationPending}
        />

        <SessionsTable
          items={items}
          meta={meta}
          page={params.page}
          pageSize={params.pageSize}
          sort={{ field: params.sort, order: params.order }}
          onSortChange={handleSortChange}
          onPageChange={(page) => handlePatchParams({ page })}
          onPageSizeChange={(pageSize) =>
            handlePatchParams({ pageSize: sessionListParamsSchema.shape.pageSize.parse(pageSize), page: 1 })
          }
          selectedIds={effectiveSelectedIds}
          onSelectedIdsChange={setSelectedIds}
          isPending={list.isPending}
          isRefetching={list.isFetching && !list.isPending}
          isPageOverflow={isPageOverflow}
          error={list.error}
          onRetry={() => void list.refetch()}
          hasFilter={hasFilter}
          hasUserFilter={Boolean(params.userId)}
          onResetFilters={handleResetFilters}
          onOpenDetail={handleOpenDetail}
          onRequestRelease={(session) => {
            setMutationPending(true);
            setEndTarget(session);
          }}
          managerUrl={config.data?.managerUrl}
        />

        <SessionEndDialog
          session={endTarget}
          open={endTarget !== null}
          onOpenChange={(open) => {
            if (!open) {
              setEndTarget(null);
              setMutationPending(false);
            }
          }}
        />

        <SessionDetailDrawer onMutationPendingChange={setMutationPending} />
      </AppPage>
    </TooltipProvider>
  );
}
