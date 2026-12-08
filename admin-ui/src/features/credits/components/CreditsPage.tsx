import { format } from 'date-fns';
import { CircleAlert, RotateCw } from 'lucide-react';
import { useEffect } from 'react';
import { AppPage } from '@/components/shared/AppPage';
import { DataTablePagination } from '@/components/shared/DataTablePagination';
import { DateRangeSelect, FilterBar, SelectFilter, type DateRangePreset } from '@/components/shared/FilterBar';
import { UserSelect } from '@/components/shared/UserSelect';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useListState } from '@/lib/use-list-state';
import { cn } from '@/lib/utils';
import { lookupUser, searchUsers, useCreditHistoryList } from '../api';
import { CREDIT_ACTION_OPTIONS, CREDIT_DATE_RANGE_OPTIONS } from '../constants';
import { creditListParamsSchema } from '../schemas';
import { getDefaultCustomDateRange, isCustomDateRangeInvalid, isValidDateString } from '../utils';
import { CreditsTable } from './CreditsTable';

export default function CreditsPage() {
  const [rawParams, setParams, reset] = useListState(creditListParamsSchema);
  const params = creditListParamsSchema.parse(rawParams);

  const dateRangeInvalid = isCustomDateRangeInvalid(params);
  const list = useCreditHistoryList(params, { enabled: !dateRangeInvalid });

  const data = list.data;
  const items = data?.items ?? [];

  // 直接打开 ?dateRange=custom 但缺起止日期时，自动补齐默认最近 7 天
  useEffect(() => {
    if (params.dateRange !== 'custom') return;
    if (isValidDateString(params.startDate) && isValidDateString(params.endDate)) return;
    const defaults = getDefaultCustomDateRange();
    setParams({
      startDate: isValidDateString(params.startDate) ? params.startDate : defaults.startDate,
      endDate: isValidDateString(params.endDate) ? params.endDate : defaults.endDate,
    });
  }, [params.dateRange, params.startDate, params.endDate, setParams]);

  // 页码越界（返回的列表为空但总数大于 0）时自动回到第 1 页
  useEffect(() => {
    if (!dateRangeInvalid && data && data.items.length === 0 && data.total > 0 && params.page > 1) {
      setParams({ page: 1 });
    }
  }, [dateRangeInvalid, data, params.page, setParams]);

  const hasActiveFilters = Boolean(
    params.userId !== undefined ||
      params.action !== undefined ||
      params.dateRange !== 'all' ||
      params.startDate !== undefined ||
      params.endDate !== undefined
  );

  const handleDateRangeChange = (nextRange: DateRangePreset) => {
    if (nextRange === 'custom') {
      const defaults = getDefaultCustomDateRange();
      setParams({
        dateRange: 'custom',
        startDate: isValidDateString(params.startDate) ? params.startDate : defaults.startDate,
        endDate: isValidDateString(params.endDate) ? params.endDate : defaults.endDate,
        page: 1,
      });
      return;
    }
    setParams({ dateRange: nextRange, page: 1 });
  };

  const handleStartDateChange = (raw: string) => {
    const today = format(new Date(), 'yyyy-MM-dd');
    const fallbackEnd = isValidDateString(params.endDate) ? params.endDate : today;
    const nextStart = raw ? raw : fallbackEnd;
    setParams({ startDate: nextStart, endDate: fallbackEnd, page: 1 });
  };

  const handleEndDateChange = (raw: string) => {
    const today = format(new Date(), 'yyyy-MM-dd');
    const nextEnd = raw ? raw : today;
    const nextStart = isValidDateString(params.startDate) ? params.startDate : nextEnd;
    setParams({ startDate: nextStart, endDate: nextEnd, page: 1 });
  };

  // 仅「时间」一列可排序，点击在 desc 与 asc 之间严格两态切换
  const handleSortChange = () => {
    const nextOrder = params.order === 'desc' ? 'asc' : 'desc';
    setParams({ sort: 'created_at', order: nextOrder, page: 1 });
  };

  const customDateInputs = (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="date"
          aria-label="开始日期"
          aria-invalid={dateRangeInvalid || undefined}
          data-testid="credits-filter-start"
          value={params.startDate ?? ''}
          onChange={(event) => handleStartDateChange(event.target.value)}
          className={cn('h-9 w-full sm:w-40', dateRangeInvalid && 'border-destructive focus-visible:ring-destructive')}
        />
        <span className="text-sm text-muted-foreground" aria-hidden="true">
          ~
        </span>
        <Input
          type="date"
          aria-label="结束日期"
          aria-invalid={dateRangeInvalid || undefined}
          data-testid="credits-filter-end"
          value={params.endDate ?? ''}
          onChange={(event) => handleEndDateChange(event.target.value)}
          className={cn('h-9 w-full sm:w-40', dateRangeInvalid && 'border-destructive focus-visible:ring-destructive')}
        />
      </div>
      {dateRangeInvalid ? (
        <p role="alert" className="flex items-center gap-1 text-xs text-destructive-text">
          <CircleAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span>开始日期不能晚于结束日期</span>
        </p>
      ) : null}
    </div>
  );

  return (
    <AppPage
      title="积分明细"
      description="全站的积分流水：充值、会话消耗、会话结束退还，按时间倒序"
      actions={
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="刷新"
          data-testid="credits-refresh"
          disabled={list.isFetching || dateRangeInvalid}
          onClick={() => void list.refetch()}
        >
          <RotateCw aria-hidden className={cn('h-4 w-4', list.isFetching && 'animate-spin')} />
        </Button>
      }
    >
      <FilterBar testId="credits-filter-bar" onReset={hasActiveFilters ? reset : undefined}>
        <div className="w-full sm:w-52">
          <UserSelect
            value={params.userId ?? null}
            onChange={(id) => setParams({ userId: id ?? undefined, page: 1 })}
            placeholder="全部用户"
            testId="credits-user-select"
            onSearch={searchUsers}
            onLookup={lookupUser}
          />
        </div>
        <SelectFilter
          label="类型"
          value={params.action}
          options={CREDIT_ACTION_OPTIONS}
          onChange={(action) => setParams({ action, page: 1 })}
          testId="credits-filter-action"
        />
        <DateRangeSelect
          value={params.dateRange}
          options={CREDIT_DATE_RANGE_OPTIONS}
          onChange={handleDateRangeChange}
          custom={customDateInputs}
          testId="credits-filter-range"
        />
      </FilterBar>

      {dateRangeInvalid ? (
        <div
          role="alert"
          data-testid="credits-table-error"
          className="flex flex-col items-center justify-center rounded-lg border bg-card px-6 py-12 text-center"
        >
          <CircleAlert aria-hidden className="mb-3 h-10 w-10 text-destructive" />
          <p className="text-base font-medium text-foreground">开始日期不能晚于结束日期</p>
        </div>
      ) : (
        <>
          <CreditsTable
            items={items}
            isPending={list.isPending}
            isRefetching={list.isFetching && !list.isPending}
            error={list.error ?? null}
            onRetry={() => void list.refetch()}
            hasActiveFilters={hasActiveFilters}
            onResetFilters={reset}
            sort={{ field: params.sort, order: params.order }}
            onSortChange={handleSortChange}
          />

          {!list.isPending && !list.error && items.length > 0 ? (
            <DataTablePagination
              page={params.page}
              pageSize={params.pageSize}
              total={data?.total ?? 0}
              totalPages={data?.totalPages ?? 1}
              onPageChange={(page) => setParams({ page })}
              onPageSizeChange={(pageSize) =>
                setParams({ pageSize: creditListParamsSchema.shape.pageSize.parse(pageSize), page: 1 })
              }
            />
          ) : null}
        </>
      )}
    </AppPage>
  );
}
