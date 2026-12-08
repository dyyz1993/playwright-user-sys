import { useQueryClient } from '@tanstack/react-query';
import { Coins, Plus, RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AppPage } from '@/components/shared/AppPage';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import {
  useDashboardMachines,
  useDashboardStats,
  useQuickCreateUser,
  useQuickRecharge,
  useRecentSessions,
} from '../api';
import { formatUpdatedAt } from '../utils';
import { MachineStatusList } from './MachineStatusList';
import { QuickCreateUserDialog } from './QuickCreateUserDialog';
import { QuickRechargeDialog } from './QuickRechargeDialog';
import { RecentSessionsTable } from './RecentSessionsTable';
import { StatsCards } from './StatsCards';

type ActiveDialog = 'create' | 'recharge' | null;

export default function DashboardPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const statsQuery = useDashboardStats();
  const sessionsQuery = useRecentSessions();
  const machinesQuery = useDashboardMachines();

  const createUserMutation = useQuickCreateUser();
  const rechargeMutation = useQuickRecharge();

  const [activeDialog, setActiveDialog] = useState<ActiveDialog>(null);
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const refreshButtonRef = useRef<HTMLButtonElement | null>(null);
  const createTriggerRef = useRef<HTMLButtonElement | null>(null);
  const rechargeTriggerRef = useRef<HTMLButtonElement | null>(null);

  const latestUpdatedAt = Math.max(statsQuery.dataUpdatedAt, sessionsQuery.dataUpdatedAt, machinesQuery.dataUpdatedAt);

  const handleRefresh = async () => {
    if (isManualRefreshing) return;
    setIsManualRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } finally {
      setIsManualRefreshing(false);
      window.setTimeout(() => {
        refreshButtonRef.current?.focus();
      }, 0);
    }
  };

  return (
    <TooltipProvider delayDuration={300}>
      <AppPage
        title="仪表盘"
        description="平台运行概览"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              ref={rechargeTriggerRef}
              type="button"
              variant="outline"
              size="sm"
              data-testid="dashboard-quick-recharge"
              onClick={() => setActiveDialog('recharge')}
            >
              <Coins aria-hidden className="h-4 w-4" />
              充值
            </Button>

            <Button
              ref={createTriggerRef}
              type="button"
              size="sm"
              data-testid="dashboard-quick-create"
              onClick={() => setActiveDialog('create')}
            >
              <Plus aria-hidden className="h-4 w-4" />
              新建用户
            </Button>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  ref={refreshButtonRef}
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="刷新"
                  data-testid="dashboard-refresh"
                  disabled={isManualRefreshing}
                  onClick={() => void handleRefresh()}
                >
                  <RefreshCw aria-hidden className={cn('h-4 w-4', isManualRefreshing && 'animate-spin')} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>刷新</TooltipContent>
            </Tooltip>

            <span
              data-testid="dashboard-updated-at"
              className="text-xs tabular-nums text-muted-foreground whitespace-nowrap"
            >
              {formatUpdatedAt(latestUpdatedAt)}
            </span>
          </div>
        }
      >
        <StatsCards
          data={statsQuery.data}
          isPending={statsQuery.isPending}
          isRefetching={statsQuery.isFetching && !statsQuery.isPending}
          error={statsQuery.error ?? null}
          onRetry={() => void statsQuery.refetch()}
        />

        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_348px]">
          <div className="min-w-0">
            <RecentSessionsTable
              sessions={sessionsQuery.data ?? []}
              isPending={sessionsQuery.isPending}
              isRefetching={sessionsQuery.isFetching && !sessionsQuery.isPending}
              error={sessionsQuery.error ?? null}
              onRetry={() => void sessionsQuery.refetch()}
            />
          </div>

          <div className="min-w-0">
            <MachineStatusList
              machines={machinesQuery.data ?? []}
              isPending={machinesQuery.isPending}
              isRefetching={machinesQuery.isFetching && !machinesQuery.isPending}
              error={machinesQuery.error ?? null}
              onRetry={() => void machinesQuery.refetch()}
            />
          </div>
        </div>

        <QuickCreateUserDialog
          open={activeDialog === 'create'}
          onOpenChange={(next) => setActiveDialog(next ? 'create' : null)}
          onSubmit={(payload) => createUserMutation.mutateAsync(payload)}
          onViewUser={(userId) => navigate(`/users?user=${userId}`)}
          returnFocusRef={createTriggerRef}
        />

        <QuickRechargeDialog
          open={activeDialog === 'recharge'}
          onOpenChange={(next) => setActiveDialog(next ? 'recharge' : null)}
          onSubmit={(params) => rechargeMutation.mutateAsync(params)}
          returnFocusRef={rechargeTriggerRef}
        />
      </AppPage>
    </TooltipProvider>
  );
}
