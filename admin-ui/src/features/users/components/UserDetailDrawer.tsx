import { SearchX, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ApiError, toApiError } from '@/api/errors';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { ErrorState } from '@/components/shared/ErrorState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatNumber } from '@/lib/format';
import { roleView, userStatusView } from '@/lib/status-labels';
import { useDeleteUser, useResetUserApiKey, useUserDetail, useUserSessionStats } from '../api';
import type { UserTarget } from '../types';
import { formatDeleteUserError, parseDrawerUserId } from '../utils';
import { ApiKeyRevealDialog } from './ApiKeyRevealDialog';
import { UserApiKeySection } from './UserApiKeySection';
import { UserDrawerHeader } from './UserDrawerHeader';
import { UserLogsPanel } from './UserLogsPanel';
import { UserSessionsPanel } from './UserSessionsPanel';

export type UserDetailDrawerProps = {
  onRecharge: (user: { id: number; username: string; credits: number }) => void;
  onEdit: (user: UserTarget) => void;
  onRefreshList: () => void;
  onDeleted?: (userId: number) => void;
};

export function UserDetailDrawer({ onRecharge, onEdit, onRefreshList, onDeleted }: UserDetailDrawerProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const userId = parseDrawerUserId(searchParams.get('user'));
  const open = userId !== null;

  const [tab, setTab] = useState<'sessions' | 'logs'>('sessions');
  const [logsActivated, setLogsActivated] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [revealedKey, setRevealedKey] = useState<{ key: string; username: string; userId: number } | null>(null);
  const [latestResetKey, setLatestResetKey] = useState<string | null>(null);

  const detailQuery = useUserDetail(userId);
  const statsQuery = useUserSessionStats(userId);
  const resetKeyMutation = useResetUserApiKey();
  const deleteMutation = useDeleteUser();

  useEffect(() => {
    setTab('sessions');
    setLogsActivated(false);
    setLatestResetKey(null);
  }, [userId]);

  const handleClose = () => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('user');
        return next;
      },
      { replace: false }
    );
  };

  const handleSessionClick = (sessionId: string) => {
    // 先把当前历史项替换为不带 user 的列表地址，再 push 会话详情，保证后退不重开抽屉（AC-users-73）
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('user');
        return next;
      },
      { replace: true }
    );
    navigate(`/sessions?session=${encodeURIComponent(sessionId)}`);
  };

  const handleConfirmResetKey = async () => {
    if (!detailQuery.data) return;
    try {
      const res = await resetKeyMutation.mutateAsync(detailQuery.data.id);
      setResetConfirmOpen(false);
      setLatestResetKey(res.data.api_key);
      setRevealedKey({
        key: res.data.api_key,
        username: detailQuery.data.username,
        userId: detailQuery.data.id,
      });
      toast.success('API Key 已重置');
    } catch (error) {
      setResetConfirmOpen(false);
      toast.error(toApiError(undefined, error).message, { duration: 6000 });
    }
  };

  const handleConfirmDelete = async () => {
    if (!detailQuery.data) return;
    const target = detailQuery.data;
    try {
      await deleteMutation.mutateAsync(target.id);
      setDeleteConfirmOpen(false);
      handleClose();
      onDeleted?.(target.id);
      toast.success(`已删除用户「${target.username}」`);
    } catch (error) {
      setDeleteConfirmOpen(false);
      toast.error(formatDeleteUserError(error), { duration: 6000 });
    }
  };

  const detail = detailQuery.data;
  const isNotFound = detailQuery.error instanceof ApiError && detailQuery.error.status === 404;
  const role = detail ? roleView(detail.role) : null;
  const status = detail ? userStatusView(detail.status) : null;

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) handleClose();
        }}
      >
        <SheetContent
          side="right"
          showCloseButton={false}
          data-testid="user-drawer"
          data-user-id={userId !== null ? String(userId) : undefined}
          className="flex h-dvh w-full max-w-none flex-col gap-0 p-0 md:w-[480px] md:max-w-[480px]"
        >
          <SheetHeader className="shrink-0 border-b px-4 py-4 md:px-6 md:py-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <SheetTitle className="flex flex-wrap items-center gap-2 text-base">
                  {detail ? (
                    <>
                      <UserAvatar username={detail.username} size="sm" />
                      <span className="truncate">{detail.username}</span>
                      {role ? <StatusBadge tone={role.tone}>{role.label}</StatusBadge> : null}
                      {status ? <StatusBadge tone={status.tone}>{status.label}</StatusBadge> : null}
                    </>
                  ) : (
                    <span>用户详情</span>
                  )}
                </SheetTitle>
                <SheetDescription className={detail ? 'text-sm text-muted-foreground tabular-nums' : 'sr-only'}>
                  {detail ? `积分 ${formatNumber(detail.credits)}` : '查看用户详情与关联记录'}
                </SheetDescription>
              </div>
              {!isNotFound ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  aria-label="关闭"
                  data-testid="user-drawer-close"
                  onClick={handleClose}
                >
                  <X aria-hidden className="h-4 w-4" />
                </Button>
              ) : null}
            </div>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto px-4 py-4 md:px-6 md:py-5">
            {detailQuery.isPending ? (
              <div data-testid="user-drawer-skeleton" className="space-y-4" aria-busy="true">
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-20 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-36 w-full" />
              </div>
            ) : isNotFound ? (
              <div
                data-testid="user-drawer-error"
                role="alert"
                className="flex flex-col items-center justify-center rounded-lg border bg-card px-6 py-12 text-center"
              >
                <SearchX aria-hidden className="mb-3 h-10 w-10 text-muted-foreground" />
                <p className="text-base font-medium text-foreground">用户不存在或已被删除</p>
                <p className="mt-1 text-sm text-muted-foreground">它可能已经被其他管理员删除</p>
                <div className="mt-4 flex items-center gap-2">
                  <Button type="button" variant="outline" data-testid="user-drawer-close" onClick={handleClose}>
                    返回列表
                  </Button>
                  <Button type="button" onClick={onRefreshList}>
                    刷新列表
                  </Button>
                </div>
              </div>
            ) : detailQuery.error || !detail ? (
              <ErrorState
                title="用户详情加载失败"
                message={detailQuery.error?.message}
                onRetry={() => void detailQuery.refetch()}
                testId="user-drawer-error"
              />
            ) : (
              <div className="space-y-6">
                <UserDrawerHeader
                  detail={detail}
                  stats={statsQuery.data}
                  statsPending={statsQuery.isPending}
                  statsError={statsQuery.error}
                  onRetryStats={() => void statsQuery.refetch()}
                  onRecharge={onRecharge}
                  onEdit={onEdit}
                  onResetKey={() => setResetConfirmOpen(true)}
                  onDelete={() => setDeleteConfirmOpen(true)}
                />

                {userId !== null ? <UserApiKeySection userId={userId} resetKeyValue={latestResetKey} /> : null}

                {userId !== null ? (
                  <Tabs
                    value={tab}
                    onValueChange={(val) => {
                      const next = val === 'logs' ? 'logs' : 'sessions';
                      setTab(next);
                      if (next === 'logs') setLogsActivated(true);
                    }}
                  >
                    <TabsList>
                      <TabsTrigger value="sessions" data-testid="user-drawer-tab-sessions">
                        最近会话
                      </TabsTrigger>
                      <TabsTrigger value="logs" data-testid="user-drawer-tab-logs">
                        操作日志
                      </TabsTrigger>
                    </TabsList>
                    <TabsContent value="sessions" className="mt-3">
                      <UserSessionsPanel userId={userId} onSessionClick={handleSessionClick} />
                    </TabsContent>
                    <TabsContent value="logs" className="mt-3">
                      <UserLogsPanel userId={userId} enabled={logsActivated} />
                    </TabsContent>
                  </Tabs>
                ) : null}
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={resetConfirmOpen}
        onOpenChange={setResetConfirmOpen}
        title="重置 API Key？"
        description={
          detail
            ? `重置后，「${detail.username}」的旧 API Key 立即失效，使用旧 Key 的程序将无法连接。此操作不可撤销。`
            : ''
        }
        confirmText="重置"
        cancelText="取消"
        destructive
        loading={resetKeyMutation.isPending}
        onConfirm={handleConfirmResetKey}
        testId="reset-key-confirm"
      />

      <ConfirmDialog
        open={deleteConfirmOpen}
        onOpenChange={setDeleteConfirmOpen}
        title={detail ? `删除用户「${detail.username}」？` : '删除用户？'}
        description="删除后不可恢复。该用户的会话记录和积分流水会保留。"
        confirmText="删除"
        cancelText="取消"
        destructive
        loading={deleteMutation.isPending}
        onConfirm={handleConfirmDelete}
        testId="delete-user-confirm"
      />

      {revealedKey ? (
        <ApiKeyRevealDialog
          open={Boolean(revealedKey)}
          onOpenChange={(next) => {
            if (!next) setRevealedKey(null);
          }}
          apiKey={revealedKey.key}
          username={revealedKey.username}
          userId={revealedKey.userId}
          onViewUser={(id) => {
            setSearchParams(
              (prev) => {
                const next = new URLSearchParams(prev);
                next.set('user', String(id));
                return next;
              },
              { replace: false }
            );
          }}
        />
      ) : null}
    </>
  );
}
