import { CircleAlert, CircleCheck, LoaderCircle, RotateCw } from 'lucide-react';
import { shortId } from '@/lib/format';
import { viewerUrl } from '@/lib/viewer';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { LivePanelState } from '../types';

export type LiveViewerStageProps = {
  state: LivePanelState;
  sessionId: string;
  /** 换一个值就重新加载 iframe（「重新连接」用；不重新建会话） */
  frameKey: number;
  /** 已结束时「会话已结束」下面的一行：「运行了 {时长}」；算不出来是 null */
  endedText: string | null;
  /** 正在建下一个会话：已结束画面里的「再开一个」显示加载态 */
  creating: boolean;
  onRetry: () => void;
  onOpenAnother: () => void;
};

/** 画面区：占满面板剩下的高度（最小 360px） */
const STAGE_CLASS = 'relative flex min-h-[360px] flex-1 flex-col overflow-hidden rounded-md border bg-muted/30';
const CENTER_CLASS = 'flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center';

/**
 * 实时画面面板的五种画面：连接中（骨架）、进行中（iframe）、已断开（遮罩 + 重新连接）、
 * 已结束、连接失败。iframe 的地址是 viewerUrl(id)，同源 Cookie 鉴权，地址里不带任何令牌；
 * 页面不读取 iframe 内部的任何东西，面板上的状态全部来自轮询。
 */
export function LiveViewerStage({
  state,
  sessionId,
  frameKey,
  endedText,
  creating,
  onRetry,
  onOpenAnother,
}: LiveViewerStageProps) {
  if (state === 'ended') {
    return (
      <div data-testid="playground-live-stage" data-state={state} className={STAGE_CLASS}>
        <div className={CENTER_CLASS}>
          <CircleCheck aria-hidden className="mb-2 h-10 w-10 text-success" />
          <p className="text-base font-medium text-foreground">会话已结束</p>
          {endedText ? <p className="text-sm text-muted-foreground">{endedText}</p> : null}
          <Button
            type="button"
            className="mt-4"
            data-testid="playground-live-another"
            disabled={creating}
            onClick={onOpenAnother}
          >
            {creating ? <LoaderCircle aria-hidden className="animate-spin" /> : null}
            {creating ? '创建中…' : '再开一个'}
          </Button>
        </div>
      </div>
    );
  }

  if (state === 'failed') {
    return (
      <div data-testid="playground-live-stage" data-state={state} className={STAGE_CLASS} role="alert">
        <div className={CENTER_CLASS}>
          <CircleAlert aria-hidden className="mb-2 h-10 w-10 text-destructive" />
          <p className="text-base font-medium text-foreground">无法显示实时画面</p>
          <p className="text-sm text-muted-foreground">会话已结束或机器不在线</p>
          <Button
            type="button"
            variant="outline"
            className="mt-4"
            data-testid="playground-live-retry"
            onClick={onRetry}
          >
            <RotateCw aria-hidden />
            重试
          </Button>
        </div>
      </div>
    );
  }

  if (state === 'connecting') {
    return (
      <div data-testid="playground-live-stage" data-state={state} className={STAGE_CLASS} aria-busy="true">
        {/* 骨架照着查看器的标签栏和工具栏的形状铺，让人知道画面会出现在这里 */}
        <div className="space-y-2 border-b bg-card p-2">
          <Skeleton className="h-6 w-40" />
          <div className="flex gap-2">
            <Skeleton className="h-7 w-24" />
            <Skeleton className="h-7 flex-1" />
          </div>
        </div>
        <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
          正在连接实时画面…
        </div>
      </div>
    );
  }

  return (
    <div data-testid="playground-live-stage" data-state={state} className={STAGE_CLASS}>
      {/* 查看器要用剪贴板、全屏、指针锁定，所以不加 sandbox */}
      <iframe
        key={frameKey}
        data-testid="playground-live-frame"
        src={viewerUrl(sessionId)}
        title={`会话 ${shortId(sessionId)} 的实时画面`}
        allow="fullscreen; clipboard-read; clipboard-write"
        className="min-h-0 w-full flex-1 border-0 bg-background"
      />
      {state === 'disconnected' ? (
        // 半透明遮罩盖在画面上；底下的 iframe 留着，重新连接后不用再建
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/70 px-6 text-center backdrop-blur-[2px]">
          <p className="flex items-center justify-center gap-1.5 text-base font-medium text-foreground">
            <CircleAlert aria-hidden className="h-5 w-5 text-destructive" />
            连接已断开
          </p>
          <Button type="button" variant="outline" data-testid="playground-live-retry" onClick={onRetry}>
            <RotateCw aria-hidden />
            重新连接
          </Button>
        </div>
      ) : null}
    </div>
  );
}
