import { useQueryClient } from '@tanstack/react-query';
import { Eraser, RotateCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AppPage } from '@/components/shared/AppPage';
import { BatchActionBar } from '@/components/shared/BatchActionBar';
import type { SortState } from '@/components/shared/DataTable';
import { FilterBar, SearchInput } from '@/components/shared/FilterBar';
import { Button } from '@/components/ui/button';
import { useListState } from '@/lib/use-list-state';
import { cn } from '@/lib/utils';
import { useStorageSystemStats, useStorageUserList } from '../api';
import { STORAGE_DATA_HINT, type StorageCleanupType } from '../constants';
import { storageListParamsSchema } from '../schemas';
import type { CleanupResult, StorageCleanupTarget, StorageUserItem } from '../types';
import { computeStorageTotalPages } from '../utils';
import { StorageCleanupDialog } from './StorageCleanupDialog';
import { StorageCleanupExpiredDialog } from './StorageCleanupExpiredDialog';
import { StorageCleanupResultDialog } from './StorageCleanupResultDialog';
import { StorageOverviewCards } from './StorageOverviewCards';
import { StorageTable } from './StorageTable';

type CleanupDialogState = {
  open: boolean;
  users: StorageCleanupTarget[];
  initialType: StorageCleanupType;
};

type CleanupResultState = {
  open: boolean;
  selectedCount: number;
  result: CleanupResult | null;
};

export default function StoragePage() {
  const queryClient = useQueryClient();
  const [rawParams, setParams, reset] = useListState(storageListParamsSchema);
  // useListState 在 zod 3.25.x 下推断偏宽，局部 parse 收窄类型
  const params = storageListParamsSchema.parse(rawParams);

  const systemStats = useStorageSystemStats();
  const userList = useStorageUserList(params);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [cleanupDialog, setCleanupDialog] = useState<CleanupDialogState>({
    open: false,
    users: [],
    initialType: 'sessions',
  });
  /** 打开清理对话框之前有焦点的元素：关闭后把焦点还给它（AC-storage-22） */
  const cleanupReturnFocusRef = useRef<HTMLElement | null>(null);
  const rememberCleanupReturnFocus = useCallback(() => {
    const el = document.activeElement;
    cleanupReturnFocusRef.current =
      el instanceof HTMLElement && el !== document.body && el !== document.documentElement ? el : null;
  }, []);
  const [cleanupResult, setCleanupResult] = useState<CleanupResultState>({
    open: false,
    selectedCount: 0,
    result: null,
  });
  const [expiredDialogOpen, setExpiredDialogOpen] = useState(false);

  const users = userList.data?.users ?? [];
  const total = userList.data?.total ?? 0;
  const limit = userList.data?.limit ?? params.pageSize;
  const totalPages = computeStorageTotalPages(total, limit);
  const offlineMachines = Math.max(systemStats.data?.offlineMachines ?? 0, userList.data?.offlineMachines ?? 0);
  const failedMachines = Math.max(systemStats.data?.failedMachines ?? 0, userList.data?.failedMachines ?? 0);
  const isRefreshing = systemStats.isFetching || userList.isFetching;
  const hasSearch = Boolean(params.q);

  // 翻页、改排序、改搜索后清空勾选
  useEffect(() => {
    setSelectedIds([]);
  }, [params.page, params.pageSize, params.q, params.sort, params.order]);

  // 页码越界保护：列表为空但 total > 0 时回到第 1 页
  const isPageOverflow = Boolean(
    !userList.isPending && !userList.error && userList.data && users.length === 0 && total > 0 && params.page > 1
  );
  useEffect(() => {
    if (isPageOverflow) {
      setParams({ page: 1 });
    }
  }, [isPageOverflow, setParams]);

  const selectedIdSet = new Set(selectedIds);
  const selectedUsers = users.filter((item) => selectedIdSet.has(String(item.userId)));
  const visibleSelectedIds = selectedUsers.map((item) => String(item.userId));
  const selectedTargets: StorageCleanupTarget[] = selectedUsers.map((item) => ({
    userId: item.userId,
    username: item.username,
  }));

  const handleRefreshAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['storage'] });
  }, [queryClient]);

  const handleSearchChange = useCallback(
    (nextValue: string) => {
      const normalized = nextValue.trim();
      if (normalized === (params.q ?? '')) return;
      setSelectedIds([]);
      setParams({ q: normalized || undefined, page: 1 });
    },
    [params.q, setParams]
  );

  const handleResetFilters = useCallback(() => {
    setSelectedIds([]);
    reset();
  }, [reset]);

  const handleSortChange = useCallback(
    (next: SortState) => {
      setSelectedIds([]);
      if (!next) {
        setParams({
          sort: params.sort,
          order: params.order === 'asc' ? 'desc' : 'asc',
          page: 1,
        });
        return;
      }
      const field = storageListParamsSchema.shape.sort.parse(next.field);
      setParams({ sort: field, order: next.order, page: 1 });
    },
    [params.order, params.sort, setParams]
  );

  const handleOpenRowCleanup = useCallback(
    (user: StorageUserItem, returnFocus?: HTMLElement | null) => {
      // 从「更多」弹层打开时弹层里的清理按钮会随弹层卸载，不能拿 document.activeElement 当回焦目标；
      // StorageRowMore 显式传入仍在页面上的「更多」触发按钮，传不了（宽屏行内按钮）才退回 activeElement
      const explicitTarget = returnFocus instanceof HTMLElement && returnFocus.isConnected ? returnFocus : null;
      if (explicitTarget) {
        cleanupReturnFocusRef.current = explicitTarget;
      } else {
        rememberCleanupReturnFocus();
      }
      setCleanupDialog({
        open: true,
        users: [{ userId: user.userId, username: user.username }],
        initialType: 'sessions',
      });
    },
    [rememberCleanupReturnFocus]
  );

  const handleOpenBatchCleanup = (type: StorageCleanupType) => {
    if (selectedTargets.length === 0) return;
    rememberCleanupReturnFocus();
    setCleanupDialog({
      open: true,
      users: [...selectedTargets],
      initialType: type,
    });
  };

  const handleCleanupConfirmed = (result: CleanupResult, selectedCount: number) => {
    setSelectedIds([]);
    setCleanupResult({ open: true, selectedCount, result });
    toast.success('清理完成');
  };

  return (
    <AppPage
      title="存储管理"
      description="各用户的磁盘占用，以及按类型清理会话数据 / 共享数据"
      actions={
        <>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="storage-cleanup-expired-open"
            onClick={() => setExpiredDialogOpen(true)}
          >
            <Eraser aria-hidden className="h-4 w-4" />
            清理过期数据
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-8 w-8"
            aria-label="刷新"
            data-testid="storage-refresh"
            disabled={isRefreshing}
            onClick={handleRefreshAll}
          >
            <RotateCw aria-hidden className={cn('h-4 w-4', isRefreshing && 'animate-spin')} />
          </Button>
        </>
      }
    >
      <StorageOverviewCards
        stats={systemStats.data}
        isPending={systemStats.isPending}
        error={systemStats.error ?? null}
        offlineMachines={offlineMachines}
        failedMachines={failedMachines}
        isRefreshing={isRefreshing}
        onRetryOverview={() => void systemStats.refetch()}
        onRefreshAll={handleRefreshAll}
      />

      <div className="space-y-3">
        <FilterBar testId="storage-filter-bar" onReset={hasSearch ? handleResetFilters : undefined}>
          <SearchInput
            value={params.q ?? ''}
            onChange={handleSearchChange}
            placeholder="搜索用户名"
            testId="storage-search"
          />
        </FilterBar>

        <p data-testid="storage-data-hint" className="text-xs text-muted-foreground">
          {STORAGE_DATA_HINT}
        </p>
      </div>

      <BatchActionBar selectedCount={visibleSelectedIds.length} onClear={() => setSelectedIds([])} unit="个用户">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="storage-batch-cleanup-sessions"
          onClick={() => handleOpenBatchCleanup('sessions')}
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          清理会话数据
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="storage-batch-cleanup-shared"
          onClick={() => handleOpenBatchCleanup('shared')}
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          清理共享数据
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="storage-batch-cleanup-all"
          onClick={() => handleOpenBatchCleanup('all')}
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          清理全部数据
        </Button>
      </BatchActionBar>

      <StorageTable
        items={users}
        total={total}
        page={params.page}
        pageSize={params.pageSize}
        totalPages={totalPages}
        sort={{ field: params.sort, order: params.order }}
        selectedIds={visibleSelectedIds}
        isPending={userList.isPending || isPageOverflow}
        isRefetching={userList.isFetching && !userList.isPending}
        error={userList.error ?? null}
        hasSearch={hasSearch}
        onSortChange={handleSortChange}
        onSelectedIdsChange={setSelectedIds}
        onPageChange={(page) => setParams({ page })}
        onPageSizeChange={(pageSize) =>
          setParams({ pageSize: storageListParamsSchema.shape.pageSize.parse(pageSize), page: 1 })
        }
        onRetry={() => void userList.refetch()}
        onResetFilters={handleResetFilters}
        onCleanupRow={handleOpenRowCleanup}
      />

      <StorageCleanupDialog
        open={cleanupDialog.open}
        onOpenChange={(open) => setCleanupDialog((prev) => ({ ...prev, open }))}
        users={cleanupDialog.users}
        initialType={cleanupDialog.initialType}
        onConfirmed={handleCleanupConfirmed}
        getReturnFocus={() => cleanupReturnFocusRef.current}
      />

      <StorageCleanupResultDialog
        open={cleanupResult.open}
        onOpenChange={(open) => setCleanupResult((prev) => ({ ...prev, open }))}
        selectedCount={cleanupResult.selectedCount}
        result={cleanupResult.result}
      />

      <StorageCleanupExpiredDialog open={expiredDialogOpen} onOpenChange={setExpiredDialogOpen} />
    </AppPage>
  );
}
