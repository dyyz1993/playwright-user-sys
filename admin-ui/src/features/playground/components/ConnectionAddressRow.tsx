import { MonitorPlay } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconCopyButton } from './IconCopyButton';

export type ConnectionAddressRowProps = {
  /** 响应里的 data.directUrl（没有就 data.browserWSEndpoint） */
  address: string;
  /** 这个会话还没结束、可以看实时画面时才显示「查看实时画面」 */
  canViewLive: boolean;
  onViewLive: () => void;
};

/** 创建会话成功后响应查看器上方的「连接地址」行：复制，以及打开这个会话的实时画面 */
export function ConnectionAddressRow({ address, canViewLive, onViewLive }: ConnectionAddressRowProps) {
  return (
    <div
      data-testid="playground-quick-session-result-ws"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border bg-muted/40 px-3 py-2"
    >
      <span className="shrink-0 text-sm text-muted-foreground">连接地址</span>
      {/* 地址很长：单行截断，悬停 title 看全文，复制的是完整值 */}
      <code title={address} className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
        {address}
      </code>
      <span className="inline-flex shrink-0 items-center gap-1">
        {canViewLive ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7"
            data-testid="playground-quick-session-view"
            onClick={onViewLive}
          >
            <MonitorPlay aria-hidden />
            查看实时画面
          </Button>
        ) : null}
        {/* 复制按钮是纯图标，可读名称「复制连接地址」 */}
        <IconCopyButton value={address} label="复制连接地址" testId="playground-quick-session-result-ws-copy" />
      </span>
    </div>
  );
}
