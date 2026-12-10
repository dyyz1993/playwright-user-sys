import { HeartPulse, LoaderCircle, Pencil, Power, RotateCw, Trash2, TriangleAlert } from 'lucide-react';
import { ApiError } from '@/api/errors';
import { CopyButton } from '@/components/shared/CopyButton';
import { DetailDrawer } from '@/components/shared/DetailDrawer';
import { ErrorState } from '@/components/shared/ErrorState';
import { KeyValueList } from '@/components/shared/KeyValueList';
import { RelativeTime } from '@/components/shared/RelativeTime';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { formatDateTime, shortId } from '@/lib/format';
import { machineBackendView, machineHealthView, machineStatusView, machineTierView } from '@/lib/status-labels';
import { useMachineDetail, useMachineSessions } from '../api';
import type { HealthCheckResult, MachineAction, MachineActionTarget, MachineEditable } from '../types';
import { canRestartMachine } from '../utils';
import { MachineHealthPanel } from './MachineHealthPanel';
import { MachineMetricsSection } from './MachineMetricsSection';
import { MachineSessionsList } from './MachineSessionsList';

/** 云端网关的 provider 列表（机器端注册自报：name / kind / 并发上限） */
function RemoteProvidersSection({
  providers,
}: {
  providers: Array<{ name: string; kind: string; maxConcurrent: number }> | null | undefined;
}) {
  if (!providers || providers.length === 0) return null;
  return (
    <div className="space-y-2 border-t pt-4">
      <p className="text-sm font-medium text-foreground">云端 Provider</p>
      <div className="space-y-2">
        {providers.map((provider) => (
          <div
            key={provider.name}
            data-testid="machine-provider-item"
            className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"
          >
            <span className="font-medium text-foreground">{provider.name}</span>
            <span className="text-muted-foreground">
              {provider.kind} · 并发上限 {provider.maxConcurrent}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export type MachineDetailDrawerProps = {
  machineId: string | null;
  healthResult?: HealthCheckResult;
  healthError?: string | null;
  isCheckingHealth?: boolean;
  isMarkingOffline?: boolean;
  onClose: () => void;
  onHealthCheck: (machineId: string) => void;
  onEdit: (machine: MachineEditable) => void;
  onAction: (action: MachineAction, machine: MachineActionTarget) => void;
};

export function MachineDetailDrawer({
  machineId,
  healthResult,
  healthError,
  isCheckingHealth = false,
  isMarkingOffline = false,
  onClose,
  onHealthCheck,
  onEdit,
  onAction,
}: MachineDetailDrawerProps) {
  const detail = useMachineDetail(machineId);
  const sessions = useMachineSessions(machineId);
  const isNotFound = detail.error instanceof ApiError && detail.error.status === 404;
  // 404 时始终显示「机器不存在」，其余失败才用列表缓存降级展示
  const machine = isNotFound ? undefined : (detail.data ?? detail.fallbackData);

  const statusView = machine ? machineStatusView(machine.status) : null;
  const healthView = machine?.healthStatus ? machineHealthView(machine.healthStatus) : null;
  const canRestart = machine ? canRestartMachine(machine.status) : false;
  const isOffline = machine?.status === 'offline';
  const offlineDisabled = isOffline || isMarkingOffline;
  const offlineTip = isOffline
    ? '这台机器已是离线状态'
    : '只把后台里的状态改成离线；机器还在运行的话，下次心跳会改回在线';

  return (
    <TooltipProvider>
      <DetailDrawer open={Boolean(machineId)} onClose={onClose} title="机器详情" testId="machine-drawer">
        {!machineId ? null : !machine && detail.isPending ? (
          <div className="space-y-4" aria-busy="true" aria-label="加载中">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : !machine && detail.error ? (
          <div data-testid="machine-drawer-error" className="space-y-4">
            {isNotFound ? (
              <div className="flex flex-col items-center justify-center rounded-lg border bg-card px-6 py-12 text-center">
                <p className="text-base font-medium text-foreground">机器不存在</p>
                <Button type="button" variant="outline" className="mt-4" onClick={onClose}>
                  返回列表
                </Button>
              </div>
            ) : (
              <ErrorState
                title="机器详情加载失败"
                message={detail.error.message}
                onRetry={() => void detail.refetch()}
              />
            )}
          </div>
        ) : machine ? (
          <div className="space-y-5">
            {detail.isError ? (
              <Alert>
                <TriangleAlert aria-hidden className="h-4 w-4" />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-foreground">
                  <span>最新数据加载失败，当前显示的是列表数据</span>
                  <Button type="button" variant="outline" size="sm" onClick={() => void detail.refetch()}>
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-foreground">{machine.hostname}</h2>
                {statusView ? <StatusBadge tone={statusView.tone}>{statusView.label}</StatusBadge> : null}
                {healthView ? <StatusBadge tone={healthView.tone}>{healthView.label}</StatusBadge> : null}
                <StatusBadge tone={machineBackendView(machine.backendType).tone}>
                  {machineBackendView(machine.backendType).label}
                </StatusBadge>
                <StatusBadge tone={machineTierView(machine.schedulingTier).tone}>
                  {machineTierView(machine.schedulingTier).label}
                </StatusBadge>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span>ID</span>
                <span className="font-mono text-foreground" title={machine.id}>
                  {shortId(machine.id)}
                </span>
                <CopyButton value={machine.id} />
              </div>
            </div>

            <KeyValueList
              items={[
                { label: '主机名', value: machine.hostname },
                { label: 'IP 地址', value: <span className="font-mono">{machine.ip}</span> },
                {
                  label: 'gRPC 端口',
                  value:
                    machine.grpcPort !== undefined && machine.grpcPort !== null ? String(machine.grpcPort) : '未设置',
                },
                {
                  label: '代理端口',
                  value:
                    machine.proxyPort !== undefined && machine.proxyPort !== null
                      ? String(machine.proxyPort)
                      : '未设置',
                },
                { label: '最大实例数', value: String(machine.maxInstances) },
                {
                  label: '最后心跳',
                  value: machine.lastSeen ? (
                    <span className="inline-flex flex-wrap items-center gap-1">
                      <RelativeTime value={machine.lastSeen} />
                      <span className="text-xs text-muted-foreground">（{formatDateTime(machine.lastSeen)}）</span>
                    </span>
                  ) : (
                    '从未连接'
                  ),
                },
              ]}
            />

            <MachineMetricsSection machine={machine} />

            {machine.backendType === 'remote' ? <RemoteProvidersSection providers={machine.remoteProviders} /> : null}

            <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:flex-wrap">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex w-full sm:w-auto">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full sm:w-auto"
                      disabled={!canRestart}
                      title={!canRestart ? '机器未连接，无法重启' : undefined}
                      data-testid="machine-drawer-restart"
                      onClick={() => onAction('restart', machine)}
                    >
                      <RotateCw aria-hidden className="h-4 w-4" />
                      重启
                    </Button>
                  </span>
                </TooltipTrigger>
                {!canRestart ? <TooltipContent>机器未连接，无法重启</TooltipContent> : null}
              </Tooltip>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full sm:w-auto"
                disabled={isCheckingHealth}
                data-testid="machine-drawer-health"
                onClick={() => onHealthCheck(machine.id)}
              >
                {isCheckingHealth ? (
                  <>
                    <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                    检查中…
                  </>
                ) : (
                  <>
                    <HeartPulse aria-hidden className="h-4 w-4" />
                    健康检查
                  </>
                )}
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full sm:w-auto"
                data-testid="machine-drawer-edit"
                onClick={() => onEdit(machine)}
              >
                <Pencil aria-hidden className="h-4 w-4" />
                编辑
              </Button>

              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex w-full sm:w-auto">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full sm:w-auto"
                      disabled={offlineDisabled}
                      title={offlineTip}
                      data-testid="machine-drawer-offline"
                      onClick={() => onAction('offline', machine)}
                    >
                      {isMarkingOffline ? (
                        <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                      ) : (
                        <Power aria-hidden className="h-4 w-4" />
                      )}
                      标记离线
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{offlineTip}</TooltipContent>
              </Tooltip>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full text-destructive-text hover:text-destructive-text sm:w-auto"
                data-testid="machine-drawer-delete"
                onClick={() => onAction('delete', machine)}
              >
                <Trash2 aria-hidden className="h-4 w-4" />
                删除
              </Button>
            </div>

            <MachineHealthPanel
              result={healthResult}
              error={healthError}
              isChecking={isCheckingHealth}
              onCheck={() => onHealthCheck(machine.id)}
            />

            <MachineSessionsList
              machineId={machine.id}
              sessions={sessions.data}
              isPending={sessions.isPending}
              error={sessions.error}
              onRetry={() => void sessions.refetch()}
              onNavigateBefore={onClose}
            />
          </div>
        ) : null}
      </DetailDrawer>
    </TooltipProvider>
  );
}
