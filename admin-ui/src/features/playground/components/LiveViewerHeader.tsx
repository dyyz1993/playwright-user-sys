import type { Ref } from 'react';
import { ExternalLink, OctagonX, X } from 'lucide-react';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Button } from '@/components/ui/button';
import { shortId } from '@/lib/format';
import { sessionStatusView } from '@/lib/status-labels';
import { openViewer } from '@/lib/viewer';
import { IconCopyButton } from './IconCopyButton';

export type LiveViewerHeaderProps = {
  sessionId: string;
  /** 头部的身份：「我自己（admin）」或「用户 U」 */
  identity: string;
  /** 会话状态；null = 还不知道（状态查询失败），徽标显示「—」 */
  status: string | null;
  /** 「已运行 mm:ss」/「运行了 {时长}」；算不出来是 null，显示「—」 */
  elapsed: string | null;
  /** 会话已结束：「结束会话」不再渲染 */
  ended: boolean;
  /** 结束请求进行中 */
  releasing: boolean;
  /** 「结束会话」按钮：确认框关掉后把焦点还给它 */
  releaseButtonRef: Ref<HTMLButtonElement | null>;
  onRelease: () => void;
  onClose: () => void;
};

const DASH = '—';
/** 第二行各项之间的分隔点，只给看得见的人；窄屏上这一行会换行，悬空的点不好看，所以窄屏不显示、只靠间距分开 */
const SEPARATOR = (
  <span aria-hidden="true" className="hidden text-muted-foreground/60 sm:inline">
    ·
  </span>
);

/**
 * 实时画面面板的头部：标题行（标题 + 新标签页打开 / 结束会话 / 关闭）和第二行
 * （会话 ID · 身份 · 状态徽标 · 时长）。窄屏时标题独占一行，三个操作在下一行靠右。
 */
export function LiveViewerHeader({
  sessionId,
  identity,
  status,
  elapsed,
  ended,
  releasing,
  releaseButtonRef,
  onRelease,
  onClose,
}: LiveViewerHeaderProps) {
  const statusView = status ? sessionStatusView(status) : null;

  return (
    <div className="space-y-2 border-b p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-base font-semibold text-foreground">实时画面</h2>
        <div className="flex items-center justify-end gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="在新标签页打开实时画面"
            data-testid="playground-live-open"
            onClick={() => openViewer(sessionId)}
          >
            <ExternalLink aria-hidden />
          </Button>
          {ended ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              ref={releaseButtonRef}
              aria-label="结束会话"
              data-testid="playground-live-release"
              disabled={releasing}
              onClick={onRelease}
              className="text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
            >
              <OctagonX aria-hidden />
              {/* 窄屏只留图标，可读名称不变 */}
              <span className="max-sm:hidden">结束会话</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="关闭实时画面"
            data-testid="playground-live-close"
            onClick={onClose}
          >
            <X aria-hidden />
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-0.5">
          {/* 前 8 位 + …；完整 ID 放在 title 里，复制按钮复制的也是完整 ID */}
          <code title={sessionId} className="truncate font-mono text-foreground">
            {shortId(sessionId)}
          </code>
          <IconCopyButton value={sessionId} label="复制会话 ID" testId="playground-live-id-copy" />
        </span>
        {SEPARATOR}
        <span className="min-w-0 truncate">{identity}</span>
        {SEPARATOR}
        <StatusBadge testId="playground-live-status" tone={statusView?.tone ?? 'neutral'}>
          {statusView?.label ?? DASH}
        </StatusBadge>
        {SEPARATOR}
        <span data-testid="playground-live-elapsed" className="tabular-nums">
          {elapsed ?? DASH}
        </span>
      </div>
    </div>
  );
}
