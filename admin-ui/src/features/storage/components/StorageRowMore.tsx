import { EllipsisVertical, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatBytes, formatNumber } from '@/lib/format';
import type { StorageUserItem } from '../types';

export type StorageRowMoreProps = {
  user: StorageUserItem;
  /** trigger 是「更多」触发按钮：它不会随弹层卸载，交给页面记为对话框关闭后的回焦目标（AC-storage-22） */
  onCleanup: (user: StorageUserItem, trigger?: HTMLElement | null) => void;
};

export function StorageRowMore({ user, onCleanup }: StorageRowMoreProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={`更多：${user.username}`}
        >
          <EllipsisVertical aria-hidden className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 space-y-3 p-3">
        <dl className="space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">合计</dt>
            <dd className="font-semibold text-foreground tabular-nums">{formatBytes(user.totalSize)}</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">会话数</dt>
            <dd className="text-foreground tabular-nums">{formatNumber(user.sessionsCount)}</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">状态</dt>
            <dd>
              <StatusBadge tone={user.isOverLimit ? 'error' : 'success'}>
                {user.isOverLimit ? '超限' : '正常'}
              </StatusBadge>
            </dd>
          </div>
        </dl>
        <div className="border-t pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full"
            aria-label={`清理 ${user.username} 的存储`}
            data-testid="storage-row-cleanup"
            onClick={() => {
              setOpen(false);
              onCleanup(user, triggerRef.current);
            }}
          >
            <Trash2 aria-hidden className="h-3.5 w-3.5" />
            清理
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
