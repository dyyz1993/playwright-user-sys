import { Coins, Download, EllipsisVertical, Plus, Trash2, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { AppPage } from '@/components/shared/AppPage';
import { BatchActionBar } from '@/components/shared/BatchActionBar';
import type { SortState } from '@/components/shared/DataTable';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useListState } from '@/lib/use-list-state';
import { buildUsersExportUrl, useBatchDeleteUsers, useDeleteUser, useUserList } from '../api';
import { BATCH_MAX } from '../constants';
import { userListParamsSchema } from '../schemas';
import type { UserListItem, UserTarget } from '../types';
import { formatDeleteUserError, parseDrawerUserId } from '../utils';
import { UserDetailDrawer } from './UserDetailDrawer';
import { UsersDialogs, type BatchResultState } from './UsersDialogs';
import { UsersFilterBar } from './UsersFilterBar';
import { UsersTable } from './UsersTable';

export default function UsersPage() {
  const [rawParams, setParams, reset] = useListState(userListParamsSchema);
  const params = userListParamsSchema.parse(rawParams);
  const [searchParams, setSearchParams] = useSearchParams();
  const list = useUserList(params);
  const deleteUser = useDeleteUser();
  const batchDelete = useBatchDeleteUsers();

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [batchCreateOpen, setBatchCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<UserTarget | null>(null);
  const [rechargeTarget, setRechargeTarget] = useState<{ id: number; username: string; credits: number } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<UserListItem | null>(null);
  const [batchRechargeOpen, setBatchRechargeOpen] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchResult, setBatchResult] = useState<BatchResultState>({
    open: false,
    title: '',
    succeededCount: 0,
    failedCount: 0,
    failures: [],
  });

  const data = list.data;
  const items = data?.items ?? [];

  useEffect(() => {
    setSelectedIds([]);
  }, [params.page, params.pageSize, params.q, params.role, params.status, params.sort, params.order]);

  useEffect(() => {
    if (data && data.total > 0 && params.page > data.totalPages) {
      setParams({ page: Math.max(1, data.totalPages) });
    }
  }, [data, params.page, setParams]);

  const itemMap = new Map(items.map((item) => [String(item.id), item]));
  const visibleSelectedIds = selectedIds.filter((id) => itemMap.has(id));
  const selectedUsers = visibleSelectedIds.map((id) => {
    const matched = itemMap.get(id);
    return { id: Number(id), username: matched?.username ?? `#${id}` };
  });
  const exceedsBatchMax = visibleSelectedIds.length > BATCH_MAX;

  const hasActiveFilters = Boolean(params.q || params.role || params.status);
  const exportUrl = buildUsersExportUrl({ q: params.q, role: params.role, status: params.status });

  const openDrawer = (id: number) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('user', String(id));
        return next;
      },
      { replace: false }
    );
  };

  const closeDrawerIfMatches = (predicate: (id: number) => boolean) => {
    const drawerId = parseDrawerUserId(searchParams.get('user'));
    if (drawerId !== null && predicate(drawerId)) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('user');
          return next;
        },
        { replace: false }
      );
    }
  };

  const handleSortChange = (next: SortState) => {
    if (!next) {
      setParams({ sort: params.sort, order: 'desc', page: 1 });
      return;
    }
    const field = userListParamsSchema.shape.sort.parse(next.field);
    setParams({ sort: field, order: next.order, page: 1 });
  };

  const handleSingleDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    try {
      await deleteUser.mutateAsync(target.id);
      setDeleteTarget(null);
      setSelectedIds((prev) => prev.filter((id) => id !== String(target.id)));
      closeDrawerIfMatches((id) => id === target.id);
      toast.success(`已删除用户「${target.username}」`);
    } catch (error) {
      setDeleteTarget(null);
      toast.error(formatDeleteUserError(error), { duration: 6000 });
    }
  };

  const handleBatchDelete = async () => {
    if (selectedUsers.length === 0) return;
    const nameById = new Map(selectedUsers.map((u) => [u.id, u.username]));
    try {
      const res = await batchDelete.mutateAsync({ userIds: selectedUsers.map((u) => u.id) });
      setBatchDeleteOpen(false);
      setSelectedIds([]);
      closeDrawerIfMatches((id) => res.deleted.includes(id));
      setBatchResult({
        open: true,
        title: '批量删除结果',
        succeededCount: res.deleted.length,
        failedCount: res.failed.length,
        failures: res.failed.map((f) => ({
          id: f.userId,
          label: `#${f.userId} ${nameById.get(f.userId) ?? ''}`.trim(),
          error: f.error,
        })),
      });
    } catch (error) {
      setBatchDeleteOpen(false);
      toast.error(toApiError(undefined, error).message, { duration: 6000 });
    }
  };

  return (
    <AppPage
      title="用户管理"
      description="管理平台上的账号、角色与积分"
      actions={
        <>
          <Button variant="outline" size="sm" asChild>
            <a href={exportUrl} download data-testid="users-export">
              <Download aria-hidden className="h-4 w-4" />
              导出 CSV
            </a>
          </Button>
          <Button type="button" size="sm" data-testid="users-create" onClick={() => setCreateOpen(true)}>
            <Plus aria-hidden className="h-4 w-4" />
            新建用户
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-8 w-8"
                aria-label="更多"
                data-testid="users-more"
              >
                <EllipsisVertical aria-hidden className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem data-testid="users-batch-create" onSelect={() => setBatchCreateOpen(true)}>
                <UserPlus aria-hidden className="h-4 w-4" />
                批量创建用户
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    >
      <UsersFilterBar
        params={params}
        hasActiveFilters={hasActiveFilters}
        isRefreshing={list.isFetching}
        onSearchChange={(q) => setParams({ q: q || undefined, page: 1 })}
        onRoleChange={(role) => setParams({ role, page: 1 })}
        onStatusChange={(status) => setParams({ status, page: 1 })}
        onReset={reset}
        onRefresh={() => void list.refetch()}
      />

      <BatchActionBar selectedCount={visibleSelectedIds.length} onClear={() => setSelectedIds([])} unit="个用户">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="users-batch-recharge"
          disabled={exceedsBatchMax}
          onClick={() => setBatchRechargeOpen(true)}
        >
          <Coins aria-hidden className="h-3.5 w-3.5" />
          批量充值
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          data-testid="users-batch-delete"
          disabled={exceedsBatchMax}
          onClick={() => setBatchDeleteOpen(true)}
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          批量删除
        </Button>
        {exceedsBatchMax ? (
          <span className="text-xs text-destructive-text">一次最多操作 {BATCH_MAX} 个用户</span>
        ) : null}
      </BatchActionBar>

      <UsersTable
        items={items}
        total={data?.total ?? 0}
        page={params.page}
        pageSize={params.pageSize}
        totalPages={data?.totalPages ?? 1}
        isPending={list.isPending}
        isRefetching={list.isFetching && !list.isPending}
        error={list.error ?? null}
        hasActiveFilters={hasActiveFilters}
        sort={{ field: params.sort, order: params.order }}
        selectedIds={visibleSelectedIds}
        onSortChange={handleSortChange}
        onSelectedIdsChange={setSelectedIds}
        onPageChange={(page) => setParams({ page })}
        onPageSizeChange={(pageSize) =>
          setParams({ pageSize: userListParamsSchema.shape.pageSize.parse(pageSize), page: 1 })
        }
        onRetry={() => void list.refetch()}
        onCreateUser={() => setCreateOpen(true)}
        onResetFilters={reset}
        onRowClick={(row) => openDrawer(row.id)}
        onRecharge={(row) => setRechargeTarget({ id: row.id, username: row.username, credits: row.credits })}
        onEdit={(row) => setEditTarget({ id: row.id, username: row.username })}
        onDelete={(row) => setDeleteTarget(row)}
      />

      <UserDetailDrawer
        onRecharge={(user) => setRechargeTarget(user)}
        onEdit={(user) => setEditTarget(user)}
        onRefreshList={() => void list.refetch()}
        onDeleted={(id) => setSelectedIds((prev) => prev.filter((item) => item !== String(id)))}
      />

      <UsersDialogs
        createOpen={createOpen}
        onCreateOpenChange={setCreateOpen}
        onCreatedUser={openDrawer}
        batchCreateOpen={batchCreateOpen}
        onBatchCreateOpenChange={setBatchCreateOpen}
        editTarget={editTarget}
        onCloseEdit={() => setEditTarget(null)}
        rechargeTarget={rechargeTarget}
        onCloseRecharge={() => setRechargeTarget(null)}
        deleteTarget={deleteTarget}
        onCloseDelete={() => setDeleteTarget(null)}
        deleteLoading={deleteUser.isPending}
        onConfirmDelete={handleSingleDelete}
        selectedUsers={selectedUsers}
        batchRechargeOpen={batchRechargeOpen}
        onBatchRechargeOpenChange={setBatchRechargeOpen}
        onBatchRechargeDone={(res) => {
          const nameById = new Map(selectedUsers.map((u) => [u.id, u.username]));
          setSelectedIds([]);
          setBatchResult({
            open: true,
            title: '批量充值结果',
            succeededCount: res.recharged.length,
            failedCount: res.failed.length,
            failures: res.failed.map((f) => ({
              id: f.userId,
              label: `#${f.userId} ${nameById.get(f.userId) ?? ''}`.trim(),
              error: f.error,
            })),
          });
        }}
        batchDeleteOpen={batchDeleteOpen}
        onBatchDeleteOpenChange={setBatchDeleteOpen}
        batchDeleteLoading={batchDelete.isPending}
        onConfirmBatchDelete={handleBatchDelete}
        batchResult={batchResult}
        onBatchResultOpenChange={(open) => setBatchResult((prev) => ({ ...prev, open }))}
      />
    </AppPage>
  );
}
