import { LoaderCircle, MonitorPlay, OctagonX, RefreshCw, User } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ApiError } from '@/api/errors';
import { useRuntimeConfig } from '@/api/queries';
import { DetailDrawer } from '@/components/shared/DetailDrawer';
import { ErrorState } from '@/components/shared/ErrorState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { shortId } from '@/lib/format';
import { sessionStatusView } from '@/lib/status-labels';
import { viewerUrl } from '@/lib/viewer';
import { useRefreshSessionStatus, useSessionDetail } from '../api';
import { canOpenViewer, canReleaseSession } from '../utils';
import { IconCopyButton } from './IconCopyButton';
import { SessionBasicInfo } from './SessionBasicInfo';
import { SessionEndDialog } from './SessionEndDialog';
import { SessionOptionsPanel } from './SessionOptionsPanel';

export type SessionDetailDrawerProps = {
  onMutationPendingChange?: (pending: boolean) => void;
};

export function SessionDetailDrawer({ onMutationPendingChange }: SessionDetailDrawerProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const sessionId = (searchParams.get('session') ?? '').trim().slice(0, 128);
  const open = sessionId.length > 0;

  const detail = useSessionDetail(sessionId);
  const config = useRuntimeConfig();
  const refreshStatus = useRefreshSessionStatus();
  const [endDialogOpen, setEndDialogOpen] = useState(false);
  const [markedNotFoundId, setMarkedNotFoundId] = useState<string | null>(null);

  const closeDrawer = () => {
    setSearchParams((prev) => {
      prev.delete('session');
      return prev;
    });
  };

  const navigateFromDrawer = (target: string) => {
    closeDrawer();
    navigate(target);
  };

  const handleRefresh = async () => {
    if (!sessionId) return;
    onMutationPendingChange?.(true);
    try {
      await refreshStatus.mutateAsync([sessionId]);
      toast.success('状态已刷新');
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setMarkedNotFoundId(sessionId);
        return;
      }
      const message = error instanceof ApiError ? error.message : '请求失败';
      toast.error(`刷新状态失败：${message}`);
    } finally {
      onMutationPendingChange?.(false);
    }
  };

  const isNotFound =
    markedNotFoundId === sessionId ||
    (detail.error instanceof ApiError && (detail.error.status === 404 || detail.error.status === 400));

  const session = detail.data;
  const statusView = session ? sessionStatusView(session.status) : null;

  return (
    <>
      <DetailDrawer open={open} onClose={closeDrawer} title="会话详情" testId="session-drawer">
        {detail.isPending && !session ? (
          <div className="space-y-4" aria-busy="true" aria-label="加载中">
            <Skeleton className="h-6 w-48" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {Array.from({ length: 6 }, (_, index) => (
                <div key={index} className="space-y-1.5">
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-4 w-32" />
                </div>
              ))}
            </div>
            <Skeleton className="h-9 w-full" />
          </div>
        ) : isNotFound ? (
          <div data-testid="session-drawer-error" className="space-y-4">
            <ErrorState title="会话不存在" message="该会话可能已被删除或地址无效" />
            <div className="flex justify-center">
              <Button type="button" variant="outline" onClick={closeDrawer}>
                返回列表
              </Button>
            </div>
          </div>
        ) : detail.error && !session ? (
          <ErrorState
            title="会话详情加载失败"
            message={detail.error.message}
            onRetry={() => void detail.refetch()}
            testId="session-drawer-error"
          />
        ) : session ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="font-mono text-sm font-medium text-foreground" title={session.id}>
                  会话 {shortId(session.id)}
                </span>
                <IconCopyButton value={session.id} label="复制会话 ID" />
              </div>
              {statusView ? <StatusBadge tone={statusView.tone}>{statusView.label}</StatusBadge> : null}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {canOpenViewer(session.status) ? (
                <Button variant="default" size="sm" className="w-full sm:w-auto" asChild>
                  <a
                    href={viewerUrl(session.id)}
                    target="_blank"
                    rel="noreferrer noopener"
                    data-testid="session-drawer-viewer"
                  >
                    <MonitorPlay aria-hidden className="h-4 w-4" />
                    打开查看器
                  </a>
                </Button>
              ) : null}

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full sm:w-auto"
                disabled={refreshStatus.isPending}
                data-testid="session-drawer-refresh"
                onClick={() => void handleRefresh()}
              >
                {refreshStatus.isPending ? (
                  <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw aria-hidden className="h-4 w-4" />
                )}
                刷新状态
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => navigateFromDrawer(`/users?user=${session.user_id}`)}
              >
                <User aria-hidden className="h-4 w-4" />
                查看用户
              </Button>

              {canReleaseSession(session.status) ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="w-full sm:w-auto"
                  data-testid="session-drawer-release"
                  onClick={() => setEndDialogOpen(true)}
                >
                  <OctagonX aria-hidden className="h-4 w-4" />
                  结束会话
                </Button>
              ) : null}
            </div>

            <SessionBasicInfo
              key={session.id}
              session={session}
              managerUrl={config.data?.managerUrl}
              onNavigateToUser={(userId) => navigateFromDrawer(`/users?user=${userId}`)}
              onNavigateToMachine={(machineId) =>
                navigateFromDrawer(`/machines?machine=${encodeURIComponent(machineId)}`)
              }
            />

            <div className="border-t pt-4">
              <SessionOptionsPanel options={session.options} />
            </div>
          </div>
        ) : null}
      </DetailDrawer>

      <SessionEndDialog
        session={session ? { id: session.id, status: session.status } : null}
        open={endDialogOpen}
        onOpenChange={(next) => {
          setEndDialogOpen(next);
          if (!next) onMutationPendingChange?.(false);
        }}
        onNotFound={() => setMarkedNotFoundId(sessionId)}
      />
    </>
  );
}
