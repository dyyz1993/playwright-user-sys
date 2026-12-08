import { EllipsisVertical, Eye, MonitorPlay, OctagonX } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { viewerUrl } from '@/lib/viewer';
import type { SessionItem } from '../types';
import { buildConnectionInfo, canOpenViewer, canReleaseSession } from '../utils';

export type SessionActionsCellProps = {
  session: SessionItem;
  managerUrl: string | null | undefined;
  onInspect: (session: SessionItem) => void;
  onRequestRelease: (session: SessionItem) => void;
  /** 移动端卡片上显示带文字按钮 */
  compact?: boolean;
};

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success('已复制');
  } catch {
    toast.error('复制失败，请手动复制');
  }
}

export function SessionActionsCell({
  session,
  managerUrl,
  onInspect,
  onRequestRelease,
  compact = false,
}: SessionActionsCellProps) {
  const showViewer = canOpenViewer(session.status);
  const showRelease = canReleaseSession(session.status);
  const conn = showViewer ? buildConnectionInfo(session, managerUrl) : null;
  const hasAnyCopyItem = Boolean(conn && (conn.wsUrl || conn.httpProxyUrl || conn.apiEndpointCopy));

  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-1.5" onClick={(event) => event.stopPropagation()}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 px-2.5 text-xs"
          onClick={() => onInspect(session)}
        >
          <Eye aria-hidden className="h-3.5 w-3.5" />
          详情
        </Button>
        {showViewer ? (
          <Button variant="outline" size="sm" className="h-8 px-2.5 text-xs" asChild>
            <a href={viewerUrl(session.id)} target="_blank" rel="noreferrer noopener" data-testid="session-row-viewer">
              <MonitorPlay aria-hidden className="h-3.5 w-3.5" />
              打开查看器
            </a>
          </Button>
        ) : null}
        {showRelease ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 px-2.5 text-xs text-destructive-text hover:text-destructive-text"
            data-testid="session-row-release"
            onClick={() => onRequestRelease(session)}
          >
            <OctagonX aria-hidden className="h-3.5 w-3.5" />
            结束会话
          </Button>
        ) : null}
        {hasAnyCopyItem && conn ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 px-2.5 text-xs"
                data-testid="session-row-more"
              >
                <EllipsisVertical aria-hidden className="h-3.5 w-3.5" />
                更多
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
              {conn.wsUrl ? (
                <DropdownMenuItem data-testid="session-row-copy-ws" onSelect={() => void copyText(conn.wsUrl ?? '')}>
                  复制 WebSocket 地址
                </DropdownMenuItem>
              ) : null}
              {conn.httpProxyUrl ? (
                <DropdownMenuItem
                  data-testid="session-row-copy-http"
                  onSelect={() => void copyText(conn.httpProxyUrl ?? '')}
                >
                  复制 HTTP 代理地址
                </DropdownMenuItem>
              ) : null}
              {conn.apiEndpointCopy ? (
                <DropdownMenuItem
                  data-testid="session-row-copy-api"
                  onSelect={() => void copyText(conn.apiEndpointCopy)}
                >
                  复制 API 端点
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex items-center justify-end gap-0.5" onClick={(event) => event.stopPropagation()}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-foreground"
            aria-label="详情"
            onClick={() => onInspect(session)}
          >
            <Eye aria-hidden className="h-3.5 w-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>详情</TooltipContent>
      </Tooltip>

      {showViewer ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-foreground" asChild>
              <a
                href={viewerUrl(session.id)}
                target="_blank"
                rel="noreferrer noopener"
                aria-label="打开查看器"
                data-testid="session-row-viewer"
              >
                <MonitorPlay aria-hidden className="h-3.5 w-3.5" />
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent>打开查看器</TooltipContent>
        </Tooltip>
      ) : null}

      {showRelease ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-destructive-text"
              aria-label="结束会话"
              data-testid="session-row-release"
              onClick={() => onRequestRelease(session)}
            >
              <OctagonX aria-hidden className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>结束会话</TooltipContent>
        </Tooltip>
      ) : null}

      {hasAnyCopyItem && conn ? (
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  aria-label="更多"
                  data-testid="session-row-more"
                >
                  <EllipsisVertical aria-hidden className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>更多</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
            {conn.wsUrl ? (
              <DropdownMenuItem data-testid="session-row-copy-ws" onSelect={() => void copyText(conn.wsUrl ?? '')}>
                复制 WebSocket 地址
              </DropdownMenuItem>
            ) : null}
            {conn.httpProxyUrl ? (
              <DropdownMenuItem
                data-testid="session-row-copy-http"
                onSelect={() => void copyText(conn.httpProxyUrl ?? '')}
              >
                复制 HTTP 代理地址
              </DropdownMenuItem>
            ) : null}
            {conn.apiEndpointCopy ? (
              <DropdownMenuItem data-testid="session-row-copy-api" onSelect={() => void copyText(conn.apiEndpointCopy)}>
                复制 API 端点
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
