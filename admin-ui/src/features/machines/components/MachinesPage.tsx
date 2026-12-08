import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { AppPage } from '@/components/shared/AppPage';
import type { SortState } from '@/components/shared/DataTable';
import { FilterBar, SearchInput, SelectFilter } from '@/components/shared/FilterBar';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useListState } from '@/lib/use-list-state';
import { useCheckMachineHealth, useMachineList, useMarkMachineOffline } from '../api';
import { MACHINE_STATUS_OPTIONS, MAX_BATCH_MACHINES } from '../constants';
import { machineListParamsSchema } from '../schemas';
import type { HealthCheckResult, MachineAction, MachineActionTarget, MachineEditable, MachineItem } from '../types';
import { canRestartMachine, sortMachines } from '../utils';
import { MachineActionDialogs } from './MachineActionDialogs';
import { MachineBatchBar } from './MachineBatchBar';
import { MachineDetailDrawer } from './MachineDetailDrawer';
import { MachineFormDialog } from './MachineFormDialog';
import { MachineHeaderActions } from './MachineHeaderActions';
import { MachinesTable } from './MachinesTable';

export default function MachinesPage() {
  const queryClient = useQueryClient();
  const [rawParams, setParams, reset] = useListState(machineListParamsSchema);
  const params = machineListParamsSchema.parse(rawParams);
  const [searchParams, setSearchParams] = useSearchParams();
  const list = useMachineList(params);
  const checkHealthMutation = useCheckMachineHealth();
  const markOfflineMutation = useMarkMachineOffline();

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [editingMachine, setEditingMachine] = useState<MachineEditable | null>(null);
  const [pendingAction, setPendingAction] = useState<{
    machine: MachineActionTarget;
    action: Exclude<MachineAction, 'offline'>;
  } | null>(null);
  const [checkAllOpen, setCheckAllOpen] = useState(false);
  const [checkingHealthId, setCheckingHealthId] = useState<string | null>(null);
  const [markingOfflineId, setMarkingOfflineId] = useState<string | null>(null);
  const [healthResults, setHealthResults] = useState<Record<string, HealthCheckResult>>({});
  const [healthErrors, setHealthErrors] = useState<Record<string, string | null>>({});

  const drawerMachineId = searchParams.get('machine');
  const rawItems = list.data?.items ?? [];
  const sortedItems = sortMachines(rawItems, params.sort, params.order);
  const total = list.data?.total ?? 0;

  const validSelectedIds = selectedIds.filter((id) => sortedItems.some((item) => item.id === id));
  const selectedMachines = sortedItems.filter((item) => validSelectedIds.includes(item.id));
  const onlineCountAll = rawItems.filter((item) => canRestartMachine(item.status)).length;
  const checkAllDisabled = onlineCountAll === 0 || onlineCountAll > MAX_BATCH_MACHINES;
  const checkAllDisabledReason =
    onlineCountAll === 0
      ? '没有在线的机器'
      : onlineCountAll > MAX_BATCH_MACHINES
        ? `一次最多操作 ${MAX_BATCH_MACHINES} 台机器，请减少选择`
        : undefined;

  const hasActiveFilter = Boolean(params.status || params.q);

  const openDrawer = (id: string) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('machine', id);
        return next;
      },
      { replace: false }
    );
  };

  const closeDrawer = () => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('machine');
        return next;
      },
      { replace: false }
    );
  };

  const handleSortChange = (next: SortState) => {
    setSelectedIds([]);
    if (!next) {
      setParams({ order: params.order === 'asc' ? 'desc' : 'asc' });
      return;
    }
    setParams({
      sort: machineListParamsSchema.shape.sort.parse(next.field),
      order: next.order,
    });
  };

  const handleOpenCreate = () => {
    setEditingMachine(null);
    setFormOpen(true);
  };

  const handleOpenEdit = (machine: MachineEditable) => {
    setEditingMachine(machine);
    setFormOpen(true);
  };

  const runMarkOffline = async (machine: MachineActionTarget) => {
    if (markingOfflineId === machine.id) return;
    setMarkingOfflineId(machine.id);
    try {
      await markOfflineMutation.mutateAsync(machine.id);
      toast.success('已标记为离线');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      toast.error(`标记离线失败：${msg}`, { duration: 6000 });
    } finally {
      setMarkingOfflineId((curr) => (curr === machine.id ? null : curr));
    }
  };

  const handleAction = (action: MachineAction, machine: MachineActionTarget) => {
    if (action === 'offline') {
      void runMarkOffline(machine);
      return;
    }
    setPendingAction({ machine, action });
  };

  const runHealthCheck = async (machineId: string, hostname: string, fromRow: boolean) => {
    if (checkingHealthId === machineId) return;
    setCheckingHealthId(machineId);
    setHealthErrors((prev) => ({ ...prev, [machineId]: null }));
    try {
      const result = await checkHealthMutation.mutateAsync(machineId);
      setHealthResults((prev) => ({ ...prev, [machineId]: result }));
      if (fromRow) {
        if (result.status === 'healthy') {
          const text =
            typeof result.responseTime === 'number'
              ? `${hostname}：健康，响应 ${result.responseTime} 毫秒`
              : `${hostname}：健康`;
          toast.success(text, {
            duration: 6000,
            action: { label: '查看详情', onClick: () => openDrawer(machineId) },
          });
        } else {
          toast.error(`${hostname}：异常（${result.error ?? '连接失败'}）`, {
            duration: 6000,
            action: { label: '查看详情', onClick: () => openDrawer(machineId) },
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      if (fromRow) {
        toast.error(`健康检查失败：${msg}`, { duration: 6000 });
      } else {
        setHealthErrors((prev) => ({ ...prev, [machineId]: msg }));
      }
    } finally {
      setCheckingHealthId((curr) => (curr === machineId ? null : curr));
    }
  };

  const handleRowHealthCheck = (machine: MachineItem) => {
    void runHealthCheck(machine.id, machine.hostname, true);
  };

  const handleDrawerHealthCheck = (machineId: string) => {
    const matched = rawItems.find((item) => item.id === machineId);
    void runHealthCheck(machineId, matched?.hostname ?? machineId, false);
  };

  return (
    <TooltipProvider>
      <AppPage
        title="机器管理"
        description="查看机器的状态与负载，维护机器登记"
        actions={
          <MachineHeaderActions
            isFetching={list.isFetching}
            checkAllDisabled={checkAllDisabled}
            checkAllDisabledReason={checkAllDisabledReason}
            onCreate={handleOpenCreate}
            onRefresh={() => void queryClient.invalidateQueries({ queryKey: ['machines'] })}
            onCheckAll={() => setCheckAllOpen(true)}
          />
        }
      >
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <FilterBar
            testId="machine-filter-bar"
            onReset={
              hasActiveFilter
                ? () => {
                    setSelectedIds([]);
                    reset();
                  }
                : undefined
            }
          >
            <SearchInput
              value={params.q ?? ''}
              placeholder="搜索主机名或 IP"
              testId="machine-search"
              onChange={(value) => {
                setSelectedIds([]);
                setParams({ q: value.trim() || undefined });
              }}
            />
            <SelectFilter
              label="状态"
              value={params.status}
              options={MACHINE_STATUS_OPTIONS}
              testId="machine-status-filter"
              onChange={(status) => {
                setSelectedIds([]);
                setParams({ status });
              }}
            />
          </FilterBar>

          {!list.isPending && !list.error ? (
            <span
              data-testid="machine-count"
              className="self-end text-sm text-muted-foreground tabular-nums md:self-auto whitespace-nowrap"
            >
              共 {total} 台机器
            </span>
          ) : null}
        </div>

        <MachineBatchBar
          machines={selectedMachines}
          allMachines={rawItems}
          checkAllOpen={checkAllOpen}
          onCheckAllOpenChange={setCheckAllOpen}
          onClear={() => setSelectedIds([])}
        />

        <MachinesTable
          data={sortedItems}
          isPending={list.isPending}
          isRefetching={list.isFetching && !list.isPending}
          error={list.error ?? null}
          onRetry={() => void list.refetch()}
          emptyTitle={hasActiveFilter ? '没有匹配的机器' : '还没有机器'}
          emptyDescription={hasActiveFilter ? undefined : '新增机器后，在这里管理它的状态和配置'}
          emptyAction={
            hasActiveFilter ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSelectedIds([]);
                  reset();
                }}
              >
                清除筛选
              </Button>
            ) : (
              <Button type="button" onClick={handleOpenCreate}>
                <Plus aria-hidden className="h-4 w-4" />
                新增机器
              </Button>
            )
          }
          sort={{ field: params.sort, order: params.order }}
          onSortChange={handleSortChange}
          selectedIds={validSelectedIds}
          onSelectedIdsChange={setSelectedIds}
          checkingHealthId={checkingHealthId}
          markingOfflineId={markingOfflineId}
          onRowClick={(machine) => openDrawer(machine.id)}
          onEdit={handleOpenEdit}
          onHealthCheck={handleRowHealthCheck}
          onAction={handleAction}
        />

        <MachineFormDialog
          open={formOpen}
          machine={editingMachine}
          onOpenChange={setFormOpen}
          onCreated={(newId) => openDrawer(newId)}
        />

        <MachineActionDialogs
          machine={pendingAction?.machine ?? null}
          action={pendingAction?.action ?? null}
          onClose={() => setPendingAction(null)}
          onDone={(action, machine) => {
            if (action === 'delete' && drawerMachineId === machine.id) {
              closeDrawer();
            }
          }}
        />

        <MachineDetailDrawer
          machineId={drawerMachineId}
          healthResult={drawerMachineId ? healthResults[drawerMachineId] : undefined}
          healthError={drawerMachineId ? healthErrors[drawerMachineId] : undefined}
          isCheckingHealth={Boolean(drawerMachineId && checkingHealthId === drawerMachineId)}
          isMarkingOffline={Boolean(drawerMachineId && markingOfflineId === drawerMachineId)}
          onClose={closeDrawer}
          onHealthCheck={handleDrawerHealthCheck}
          onEdit={handleOpenEdit}
          onAction={handleAction}
        />
      </AppPage>
    </TooltipProvider>
  );
}
