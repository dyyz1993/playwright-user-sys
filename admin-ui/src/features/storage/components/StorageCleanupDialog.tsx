import { LoaderCircle, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { useCleanupStorageMutation } from '../api';
import {
  STORAGE_CLEANUP_TYPES,
  STORAGE_CLEANUP_TYPE_DESCRIPTION,
  STORAGE_CLEANUP_TYPE_LABEL,
  type StorageCleanupType,
} from '../constants';
import type { CleanupResult, StorageCleanupTarget } from '../types';
import { formatCleanupUserNames } from '../utils';

export type StorageCleanupDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  users: StorageCleanupTarget[];
  initialType: StorageCleanupType;
  onConfirmed: (result: CleanupResult, selectedCount: number) => void;
  /** 关闭后把焦点还给它（例如触发行内清理的那一行的「清理」按钮，AC-storage-22）；取到的元素还连在页面上才聚焦 */
  getReturnFocus?: () => HTMLElement | null;
};

export function StorageCleanupDialog({
  open,
  onOpenChange,
  users,
  initialType,
  onConfirmed,
  getReturnFocus,
}: StorageCleanupDialogProps) {
  const [cleanupType, setCleanupType] = useState<StorageCleanupType>(initialType);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const getReturnFocusRef = useRef(getReturnFocus);
  getReturnFocusRef.current = getReturnFocus;
  const cleanupMutation = useCleanupStorageMutation();

  useEffect(() => {
    if (open) {
      setCleanupType(initialType);
    }
  }, [open, initialType]);

  const isSingle = users.length === 1;
  const title = isSingle ? `清理用户 ${users[0]?.username ?? ''} 的存储？` : `清理 ${users.length} 个用户的存储？`;
  const isAllType = cleanupType === 'all';

  const handleConfirm = async () => {
    if (users.length === 0 || cleanupMutation.isPending) return;
    try {
      const result = await cleanupMutation.mutateAsync({
        userIds: users.map((u) => u.userId),
        type: cleanupType,
      });
      onOpenChange(false);
      onConfirmed(result, users.length);
    } catch (error) {
      const message = toApiError(undefined, error).message;
      toast.error(`清理失败：${message}`, { duration: 6000 });
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (cleanupMutation.isPending && !next) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        showCloseButton={false}
        data-testid="storage-cleanup-dialog"
        className="sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // 底座在关闭时只聚焦 DialogTrigger，这里是受控打开、没有 Trigger：不拦下的话焦点会丢到 body
          // （AC-storage-22：关闭后焦点回到触发行的「清理」按钮）。走到这里时退出动画已放完、对话框已卸载
          event.preventDefault();
          const target = getReturnFocusRef.current?.();
          if (target?.isConnected) target.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => {
          if (cleanupMutation.isPending) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (cleanupMutation.isPending) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (cleanupMutation.isPending) event.preventDefault();
        }}
      >
        {!cleanupMutation.isPending ? (
          <DialogClose
            aria-label="关闭"
            className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden"
          >
            <X aria-hidden className="h-4 w-4" />
          </DialogClose>
        ) : null}

        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {!isSingle ? (
            <DialogDescription className="text-foreground">
              要清理的用户：{formatCleanupUserNames(users)}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">选择清理类型并确认操作</DialogDescription>
          )}
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-sm font-medium text-foreground">清理类型</p>
            <ToggleGroup
              type="single"
              value={cleanupType}
              onValueChange={(value) => {
                if (value) setCleanupType(value as StorageCleanupType);
              }}
              disabled={cleanupMutation.isPending}
              data-testid="storage-cleanup-type"
              className="grid w-full grid-cols-3 rounded-lg border bg-muted/40 p-1"
            >
              {STORAGE_CLEANUP_TYPES.map((type) => (
                <ToggleGroupItem
                  key={type}
                  value={type}
                  className="h-8 rounded-md px-2 text-sm data-[state=on]:bg-background data-[state=on]:font-medium data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                >
                  {STORAGE_CLEANUP_TYPE_LABEL[type]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          <div
            className={cn(
              'flex items-start gap-2.5 rounded-lg border p-3 text-sm leading-relaxed text-foreground',
              isAllType ? 'border-destructive/30 bg-destructive/10' : 'border-warning/30 bg-warning/10'
            )}
          >
            <TriangleAlert
              aria-hidden
              className={cn('mt-0.5 h-4 w-4 shrink-0', isAllType ? 'text-destructive-text' : 'text-warning-text')}
            />
            <span>{STORAGE_CLEANUP_TYPE_DESCRIPTION[cleanupType]}</span>
          </div>
        </div>

        <DialogFooter>
          <Button
            ref={cancelRef}
            type="button"
            variant="outline"
            disabled={cleanupMutation.isPending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid="storage-cleanup-confirm"
            disabled={cleanupMutation.isPending}
            onClick={() => void handleConfirm()}
          >
            {cleanupMutation.isPending ? (
              <>
                <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                清理中…
              </>
            ) : (
              '确认清理'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
