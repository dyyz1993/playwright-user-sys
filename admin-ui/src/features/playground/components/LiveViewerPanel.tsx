import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';
import { useAdminSessionDetail, useReleaseAdminSessionMutation } from '../api';
import { LIVE_FOOTER_NOTE, LIVE_PANEL_DESKTOP_MEDIA, LIVE_RECONNECT_REFETCH_DELAY_MS } from '../constants';
import type { LivePanelState } from '../types';
import { formatElapsed, isSessionEndedStatus, livePanelState } from '../utils';
import { FocusReturnConfirmDialog } from './FocusReturnConfirmDialog';
import { LiveViewerHeader } from './LiveViewerHeader';
import { LiveViewerStage } from './LiveViewerStage';

export type LiveViewerPanelProps = {
  sessionId: string;
  /** 头部显示的身份：「我自己（admin）」或「用户 U」（创建动作带过来的上下文） */
  identity: string;
  /** false = 收起：不渲染面板，也不再轮询；会话继续运行 */
  open: boolean;
  /** 正在建下一个会话（「再开一个」进行中） */
  creating: boolean;
  /** true = 面板是刚建出会话后自动打开的，打开时把焦点带进面板；重新打开已有的面板时不传 */
  focusOnOpen?: boolean;
  onClose: () => void;
  /** 面板底部 / 已结束画面里的「再开一个」 */
  onCreateAnother: () => void;
  /** 会话是否已结束（轮询读到的，或在这里结束的）：页面据此决定还显不显示「查看实时画面」 */
  onEndedChange?: (ended: boolean) => void;
};

/** 能用 Tab 到的元素（iframe 是浏览器原生可聚焦的，不在这个清单里：焦点进了远程页面后按键也传不出来） */
const TABBABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 面板里能 Tab 到的元素，按文档顺序 */
function tabbables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter(
    (element) => element.tabIndex >= 0 && !element.closest('[hidden], [inert]')
  );
}

/** 当前是不是「停靠栏」形态（≥1280px）；环境里没有 matchMedia 时按停靠栏算 */
function isDockedLayout(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia(LIVE_PANEL_DESKTOP_MEDIA).matches;
}

/**
 * 面板在手机 / 平板上是盖满视口的全屏层；在桌面（≥1280px）是停靠在右侧的 480px 栏，不是模态。
 * 停靠栏直接锚定在视口上：上沿 = 顶栏（3.5rem）+ 内容区内边距（1.5rem），下沿、右沿 = 内容区内边距，
 * 高度正好贯穿视口、不跟着左侧内容滚动。不用 sticky：它的约束矩形跟滚动容器内边距的处理方式耦合，各浏览器不完全一致。
 * 页面在面板打开时给左侧内容让出 480px + 间距。
 */
const PANEL_CLASS =
  'fixed inset-0 z-50 flex flex-col bg-background outline-none xl:inset-auto xl:top-20 xl:right-6 xl:bottom-6 xl:z-40 xl:w-[480px] xl:overflow-y-auto xl:rounded-lg xl:border xl:bg-card xl:shadow-sm';

/**
 * 实时画面面板：头部（会话 ID / 身份 / 状态 / 时长 + 三个操作）、查看器画面（五种画面）、底部说明。
 * 面板上的状态全部来自轮询 GET /api/admin/sessions/{id}；结束会话走管理员接口。
 */
export function LiveViewerPanel({
  sessionId,
  identity,
  open,
  creating,
  focusOnOpen = false,
  onClose,
  onCreateAnother,
  onEndedChange,
}: LiveViewerPanelProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const releaseButtonRef = useRef<HTMLButtonElement | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  /** 在这里结束了会话（200 / 409 / 404）：之后一律按「已结束」显示，不再轮询 */
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const release = useReleaseAdminSessionMutation();
  // 停靠栏（桌面）不是模态：焦点可以在面板和左侧内容之间来回走；全屏层盖住了整个页面，焦点圈在面板里
  const [docked, setDocked] = useState(isDockedLayout);

  const detail = useAdminSessionDetail(sessionId, { enabled: open && endedAt === null });

  const state: LivePanelState =
    endedAt !== null ? 'ended' : detail.isError ? 'failed' : livePanelState(detail.data?.status);
  const ended = state === 'ended';
  const ticking = state === 'running' || state === 'connecting' || state === 'disconnected';
  const now = useNow(ticking ? 1_000 : 60_000);

  // 在这里结束的：时长算到结束那一刻；徽标按最后一个已知状态，没读到过就算「已完成」
  const timeInput =
    detail.data && endedAt !== null ? { ...detail.data, end_time: new Date(endedAt).toISOString() } : detail.data;
  const elapsed = timeInput ? formatElapsed(timeInput, now) : null;
  const lastStatus = detail.data?.status;
  const status: string | null =
    endedAt !== null
      ? isSessionEndedStatus(lastStatus) && lastStatus
        ? lastStatus
        : 'completed'
      : (lastStatus ?? (state === 'failed' ? null : 'created'));

  useEffect(() => {
    onEndedChange?.(ended);
  }, [ended, onEndedChange]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(LIVE_PANEL_DESKTOP_MEDIA);
    const onChange = () => setDocked(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  // 全屏层（手机 / 平板）打开时把焦点挪进来：它盖住了整个页面，焦点不能留在底下；
  // 停靠栏只在「打开一个浏览器」刚建出会话时把焦点带进来（点这个按钮就是要看画面），重新打开时不挪
  useEffect(() => {
    if (open && (focusOnOpen || !docked)) rootRef.current?.focus();
  }, [open, docked, focusOnOpen]);

  useEffect(
    () => () => {
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
    },
    []
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const root = event.currentTarget;
    // 结束会话的确认框叠在面板上：它的按键（Esc、Tab）归它自己管
    if (confirmOpen || !(event.target instanceof Node) || !root.contains(event.target)) return;
    // 焦点在面板里时按 Esc 收起面板
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    // 全屏层盖住了整个页面：Tab 在面板里循环，不跑到被盖住的内容上（停靠栏不是模态，不拦）
    if (event.key !== 'Tab' || docked) return;
    const items = tabbables(root);
    if (items.length === 0) {
      event.preventDefault();
      root.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const atEdge = event.shiftKey ? active === first || active === root : active === last || active === root;
    if (!atEdge) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  };

  const handleReconnect = () => {
    // 重新加载 iframe，不重新建会话；立刻查一次，再给查看器一点时间连上后补查一次
    setFrameKey((key) => key + 1);
    void detail.refetch();
    if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = window.setTimeout(() => {
      void detail.refetch();
    }, LIVE_RECONNECT_REFETCH_DELAY_MS);
  };

  const handleRelease = async () => {
    try {
      const result = await release.mutateAsync(sessionId);
      setConfirmOpen(false);
      if (result.status === 200 || result.status === 409) {
        toast.success('会话已结束');
        setEndedAt(Date.now());
      } else if (result.status === 404) {
        toast.error('会话不存在或已被删除');
        setEndedAt(Date.now());
      } else {
        toast.error(`结束会话失败：${result.message}`);
      }
    } catch {
      setConfirmOpen(false);
      toast.error('结束会话失败');
    }
  };

  if (!open) return null;

  return (
    <div
      ref={rootRef}
      data-testid="playground-live-panel"
      data-state={state}
      role="complementary"
      aria-label="实时画面"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className={PANEL_CLASS}
    >
      <LiveViewerHeader
        sessionId={sessionId}
        identity={identity}
        status={status}
        elapsed={elapsed}
        ended={ended}
        releasing={release.isPending}
        releaseButtonRef={releaseButtonRef}
        onRelease={() => setConfirmOpen(true)}
        onClose={onClose}
      />

      {/* 头部和底部说明固定，画面区占满剩下的高度 */}
      <div className={cn('flex min-h-0 flex-1 flex-col p-3', !ended && 'pb-0')}>
        <LiveViewerStage
          state={state}
          sessionId={sessionId}
          frameKey={frameKey}
          endedText={elapsed}
          creating={creating}
          onRetry={state === 'failed' ? () => void detail.refetch() : handleReconnect}
          onOpenAnother={onCreateAnother}
        />
      </div>

      {!ended ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{LIVE_FOOTER_NOTE}</p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="playground-live-another"
            disabled={creating}
            onClick={onCreateAnother}
          >
            {creating ? '创建中…' : '再开一个'}
          </Button>
        </div>
      ) : null}

      <FocusReturnConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        getReturnFocus={() => releaseButtonRef.current ?? rootRef.current}
        title="结束这个会话？"
        description="浏览器会被关闭，正在进行的操作会中断。此操作不可撤销。"
        confirmText="结束会话"
        cancelText="取消"
        destructive
        loading={release.isPending}
        testId="playground-live-release-confirm"
        onConfirm={() => void handleRelease()}
      />
    </div>
  );
}
