import { ChevronRight, LoaderCircle, MonitorPlay } from 'lucide-react';
import { type KeyboardEvent, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import type { RecentSession } from '../types';
import { RecentSessionDesktopTable } from './RecentSessionDesktopTable';
import { RecentSessionMobileList } from './RecentSessionMobileList';

export type RecentSessionsTableProps = {
  sessions: RecentSession[];
  isPending: boolean;
  isRefetching?: boolean;
  error: Error | null;
  onRetry: () => void;
};

const MOBILE_MEDIA_QUERY = '(max-width: 767px)';

function subscribeMobile(callback: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(MOBILE_MEDIA_QUERY);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

function getMobileSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

function useIsMobile(): boolean {
  return useSyncExternalStore(subscribeMobile, getMobileSnapshot, () => false);
}

export function RecentSessionsTable({
  sessions,
  isPending,
  isRefetching = false,
  error,
  onRetry,
}: RecentSessionsTableProps) {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const showSkeleton = useDelayedPending(isPending);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const openSessionDetail = (sessionId: string) => {
    navigate(`/sessions?session=${encodeURIComponent(sessionId)}`);
  };

  const handleRowKeyDown = (event: KeyboardEvent<HTMLElement>, sessionId: string) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openSessionDetail(sessionId);
    }
  };

  const handleCopySessionId = async (sessionId: string) => {
    try {
      await navigator.clipboard.writeText(sessionId);
      setCopiedId(sessionId);
      toast.success('已复制');
      window.setTimeout(() => {
        setCopiedId((current) => (current === sessionId ? null : current));
      }, 1500);
    } catch {
      toast.error('复制失败，请手动复制');
    }
  };

  const renderContent = () => {
    if (isPending) {
      if (!showSkeleton) return <div className="min-h-[240px]" aria-busy="true" />;
      if (isMobile) {
        return (
          <RecentSessionMobileList
            sessions={sessions}
            isPending
            isRefetching={false}
            copiedId={copiedId}
            onOpenDetail={openSessionDetail}
            onRowKeyDown={handleRowKeyDown}
            onCopyId={(id) => void handleCopySessionId(id)}
          />
        );
      }
      return (
        <RecentSessionDesktopTable
          sessions={sessions}
          isPending
          isRefetching={false}
          copiedId={copiedId}
          onOpenDetail={openSessionDetail}
          onRowKeyDown={handleRowKeyDown}
          onCopyId={(id) => void handleCopySessionId(id)}
        />
      );
    }

    if (error) {
      return (
        <div className="px-4 pb-4 md:px-6">
          <ErrorState
            testId="dashboard-recent-sessions-error"
            title="最近会话加载失败"
            message={error.message}
            onRetry={onRetry}
          />
        </div>
      );
    }

    if (sessions.length === 0) {
      return (
        <div className="px-4 pb-4 md:px-6">
          <EmptyState
            testId="dashboard-recent-sessions-empty"
            icon={MonitorPlay}
            title="暂无会话"
            description="用户创建会话后会显示在这里"
          />
        </div>
      );
    }

    if (isMobile) {
      return (
        <RecentSessionMobileList
          sessions={sessions}
          isPending={false}
          isRefetching={isRefetching}
          copiedId={copiedId}
          onOpenDetail={openSessionDetail}
          onRowKeyDown={handleRowKeyDown}
          onCopyId={(id) => void handleCopySessionId(id)}
        />
      );
    }

    return (
      <RecentSessionDesktopTable
        sessions={sessions}
        isPending={false}
        isRefetching={isRefetching}
        copiedId={copiedId}
        onOpenDetail={openSessionDetail}
        onRowKeyDown={handleRowKeyDown}
        onCopyId={(id) => void handleCopySessionId(id)}
      />
    );
  };

  if (isMobile) {
    return (
      <section className="min-w-0 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">最近会话</h2>
            {isRefetching && !isPending ? (
              <LoaderCircle aria-label="刷新中" className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
            ) : null}
          </div>
          <Link
            to="/sessions"
            data-testid="dashboard-recent-sessions-all"
            className="inline-flex min-h-6 items-center gap-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            查看全部
            <ChevronRight aria-hidden className="h-3.5 w-3.5" />
          </Link>
        </div>
        {renderContent()}
      </section>
    );
  }

  return (
    <Card className="min-w-0 gap-0 py-4">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 px-4 pb-3 md:px-5">
        <div className="flex items-center gap-2">
          <CardTitle className="text-base font-semibold">最近会话</CardTitle>
          {isRefetching && !isPending ? (
            <LoaderCircle aria-label="刷新中" className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
          ) : null}
        </div>
        <Link
          to="/sessions"
          data-testid="dashboard-recent-sessions-all"
          className="inline-flex min-h-6 items-center gap-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          查看全部
          <ChevronRight aria-hidden className="h-3.5 w-3.5" />
        </Link>
      </CardHeader>
      <CardContent className="p-0">{renderContent()}</CardContent>
    </Card>
  );
}
