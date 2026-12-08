import { CircleAlert, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AppPage } from '@/components/shared/AppPage';
import { DataTable } from '@/components/shared/DataTable';
import { DataTablePagination } from '@/components/shared/DataTablePagination';
import { DateRangeSelect, FilterBar, SearchInput, SelectFilter } from '@/components/shared/FilterBar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useListState } from '@/lib/use-list-state';
import { cn } from '@/lib/utils';
import { useOperationLogList, useOperationLogStats } from '../api';
import { LOG_DATE_RANGE_OPTIONS, LOG_STATS_RANGE } from '../constants';
import { logListParamsSchema, type LogDateRange } from '../schemas';
import type { LogListItem } from '../types';
import { buildLogActionOptions, getDefaultCustomDateRange, isCustomDateRangeInvalid } from '../utils';
import { LogDetailDialog } from './LogDetailDialog';
import { logColumns } from './LogsTable';

export default function LogsPage() {
  const [rawParams, setParams, reset] = useListState(logListParamsSchema);
  const params = logListParamsSchema.parse(rawParams);

  const isCustom = params.dateRange === 'custom';
  const isInvalidRange = isCustom && isCustomDateRangeInvalid(params.startDate, params.endDate);
  const isCustomReady = !isCustom || (Boolean(params.startDate) && Boolean(params.endDate) && !isInvalidRange);

  const list = useOperationLogList(params, { enabled: isCustomReady });
  const stats = useOperationLogStats(params);

  const [activeLog, setActiveLog] = useState<LogListItem | null>(null);
  const lastTriggerRowIdRef = useRef<string | null>(null);

  const data = list.data;
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;

  // 页码越界时自动回到第 1 页（replace，不产生历史记录）
  useEffect(() => {
    if (!list.isPending && !list.error && items.length === 0 && total > 0 && params.page > 1) {
      setParams({ page: 1 });
    }
  }, [list.isPending, list.error, items.length, total, params.page, setParams]);

  const hasFilters = Boolean(
    params.q || params.action || params.dateRange !== 'all' || params.startDate || params.endDate
  );

  const showCount = LOG_STATS_RANGE[params.dateRange].showCount;
  const actionOptions = buildLogActionOptions(stats.data?.byAction, {
    showCount,
    currentAction: params.action,
  });

  const isRefreshing = list.isFetching || stats.isFetching;

  const handleDateRangeChange = (next: LogDateRange) => {
    if (next === 'custom') {
      const defaults = getDefaultCustomDateRange();
      setParams({
        dateRange: 'custom',
        startDate: params.startDate ?? defaults.startDate,
        endDate: params.endDate ?? defaults.endDate,
        page: 1,
      });
      return;
    }
    setParams({
      dateRange: next,
      startDate: undefined,
      endDate: undefined,
      page: 1,
    });
  };

  const handleStartDateChange = (value: string) => {
    if (!value) {
      const fallback = params.endDate ?? getDefaultCustomDateRange().endDate;
      setParams({ startDate: fallback, page: 1 });
      return;
    }
    setParams({ startDate: value, page: 1 });
  };

  const handleEndDateChange = (value: string) => {
    if (!value) {
      const fallback = getDefaultCustomDateRange().endDate;
      setParams({ endDate: fallback, page: 1 });
      return;
    }
    setParams({ endDate: value, page: 1 });
  };

  const handleRefresh = () => {
    void stats.refetch();
    if (isCustomReady) void list.refetch();
  };

  const handleRowClick = (row: LogListItem) => {
    lastTriggerRowIdRef.current = String(row.id);
    setActiveLog(row);
  };

  const handleDialogOpenChange = (open: boolean) => {
    if (open) return;
    setActiveLog(null);
    const rowId = lastTriggerRowIdRef.current;
    if (rowId) {
      window.requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-row-id="${rowId}"]`);
        el?.focus();
      });
    }
  };

  const tableContainerTestId = list.isPending
    ? 'logs-table-skeleton'
    : list.error
      ? 'logs-table-error'
      : items.length === 0
        ? 'logs-table-empty'
        : 'logs-table';

  return (
    <AppPage
      title="操作日志"
      description="管理员在系统里执行的操作记录，按时间倒序"
      actions={
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="刷新"
          data-testid="logs-refresh"
          disabled={isRefreshing}
          onClick={handleRefresh}
        >
          <RotateCw aria-hidden className={cn('h-4 w-4', isRefreshing && 'animate-spin')} />
        </Button>
      }
    >
      <div className="space-y-2">
        <FilterBar testId="logs-filter-bar" onReset={hasFilters ? reset : undefined}>
          <SearchInput
            value={params.q ?? ''}
            placeholder="搜索操作人、目标用户、详情"
            testId="logs-search"
            onChange={(q) => setParams({ q: q.trim().slice(0, 64) || undefined, page: 1 })}
          />

          <div className="flex flex-wrap items-center gap-2">
            <SelectFilter
              label="操作类型"
              value={params.action}
              options={actionOptions}
              placeholder={stats.isPending ? '加载中…' : '全部操作类型'}
              testId="logs-filter-action"
              onChange={(action) => setParams({ action, page: 1 })}
            />
            {stats.error ? (
              <span
                data-testid="logs-filter-action-error"
                className="inline-flex items-center gap-1.5 text-xs text-destructive-text"
              >
                <span>操作类型加载失败</span>
                <button
                  type="button"
                  onClick={() => void stats.refetch()}
                  className="font-medium underline hover:no-underline"
                >
                  重试
                </button>
              </span>
            ) : null}
          </div>

          <DateRangeSelect
            value={params.dateRange}
            options={LOG_DATE_RANGE_OPTIONS}
            testId="logs-filter-range"
            onChange={handleDateRangeChange}
            custom={
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="date"
                  aria-label="开始日期"
                  data-testid="logs-filter-start"
                  value={params.startDate ?? ''}
                  onChange={(event) => handleStartDateChange(event.target.value)}
                  className="h-9 w-40"
                />
                <span className="text-sm text-muted-foreground">~</span>
                <Input
                  type="date"
                  aria-label="结束日期"
                  data-testid="logs-filter-end"
                  value={params.endDate ?? ''}
                  onChange={(event) => handleEndDateChange(event.target.value)}
                  className="h-9 w-40"
                />
              </div>
            }
          />
        </FilterBar>

        {isInvalidRange ? (
          <p className="flex items-center gap-1.5 text-xs text-destructive-text">
            <CircleAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
            <span>开始日期不能晚于结束日期</span>
          </p>
        ) : null}
      </div>

      {isInvalidRange ? (
        <div
          data-testid="logs-table-empty"
          className="flex flex-col items-center justify-center gap-2 rounded-lg border bg-card px-4 py-12 text-center"
        >
          <CircleAlert aria-hidden className="h-6 w-6 text-destructive-text" />
          <p className="text-sm font-medium text-destructive-text">开始日期不能晚于结束日期</p>
        </div>
      ) : (
        <div data-testid={tableContainerTestId}>
          <DataTable
            columns={logColumns}
            data={items}
            getRowId={(row) => String(row.id)}
            isPending={list.isPending}
            isRefetching={list.isFetching && !list.isPending}
            error={list.error ?? null}
            errorTitle="操作日志加载失败"
            onRetry={() => void list.refetch()}
            emptyTitle={hasFilters ? '没有符合条件的操作日志' : '还没有操作日志'}
            emptyDescription={hasFilters ? '换一个操作类型或日期范围试试' : '管理员登录、创建用户等操作后会出现在这里'}
            emptyAction={
              hasFilters ? (
                <Button type="button" variant="outline" size="sm" onClick={reset}>
                  清除筛选
                </Button>
              ) : undefined
            }
            sort={null}
            onSortChange={() => {}}
            selectedIds={[]}
            onSelectedIdsChange={() => {}}
            onRowClick={handleRowClick}
          />
        </div>
      )}

      {!isInvalidRange && !list.isPending && !list.error && total > 0 ? (
        <DataTablePagination
          page={params.page}
          pageSize={params.pageSize}
          total={total}
          totalPages={totalPages}
          onPageChange={(page) => setParams({ page })}
          onPageSizeChange={(pageSize) =>
            setParams({ pageSize: logListParamsSchema.shape.pageSize.parse(pageSize), page: 1 })
          }
        />
      ) : null}

      <LogDetailDialog open={activeLog !== null} log={activeLog} onOpenChange={handleDialogOpenChange} />
    </AppPage>
  );
}
