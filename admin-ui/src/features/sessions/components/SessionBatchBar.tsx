import { useState } from 'react';
import { toast } from 'sonner';
import { ApiError } from '@/api/errors';
import { BatchActionBar } from '@/components/shared/BatchActionBar';
import { BatchResultDialog, type BatchFailure } from '@/components/shared/BatchResultDialog';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { shortId } from '@/lib/format';
import { useBatchReleaseSessions } from '../api';
import { MAX_SESSION_BATCH_LIMIT } from '../constants';
import type { SessionItem } from '../types';
import { pickReleasableSessionIds } from '../utils';

export type SessionBatchBarProps = {
  sessions: SessionItem[];
  onClear: () => void;
  onPendingChange?: (pending: boolean) => void;
};

type BatchDialogState = {
  open: boolean;
  succeededCount: number;
  failedCount: number;
  failures: BatchFailure[];
};

export function SessionBatchBar({ sessions, onClear, onPendingChange }: SessionBatchBarProps) {
  const batchRelease = useBatchReleaseSessions();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resultState, setResultState] = useState<BatchDialogState>({
    open: false,
    succeededCount: 0,
    failedCount: 0,
    failures: [],
  });

  const selectedCount = sessions.length;
  const releasableIds = pickReleasableSessionIds(
    sessions.map((item) => item.id),
    sessions
  );
  const releasableCount = releasableIds.length;
  const skippedCount = selectedCount - releasableCount;
  const overLimit = releasableCount > MAX_SESSION_BATCH_LIMIT;
  const disabled = releasableCount === 0 || overLimit;
  const disabledReason =
    releasableCount === 0
      ? '所选会话都已结束，无需结束'
      : overLimit
        ? `一次最多结束 ${MAX_SESSION_BATCH_LIMIT} 个会话`
        : undefined;

  const confirmDescription =
    skippedCount > 0
      ? `所选 ${selectedCount} 个会话里有 ${releasableCount} 个可以结束，只会结束这 ${releasableCount} 个；其余 ${skippedCount} 个已完成或已过期，不做处理。正在使用的人会断开连接。此操作无法撤销`
      : '这些会话在机器上的浏览器实例会被关闭并停止计费，正在使用的人会断开连接。此操作无法撤销';

  const handleConfirm = async () => {
    onPendingChange?.(true);
    try {
      const res = await batchRelease.mutateAsync(releasableIds);
      setConfirmOpen(false);
      onClear();
      setResultState({
        open: true,
        succeededCount: res.released.length,
        failedCount: res.failed.length,
        failures: res.failed.map((item) => ({
          id: item.sessionId,
          label: shortId(item.sessionId),
          error: item.error,
        })),
      });
    } catch (error) {
      setConfirmOpen(false);
      const message = error instanceof ApiError ? error.message : '请求失败';
      toast.error(`批量结束失败：${message}`);
    } finally {
      onPendingChange?.(false);
    }
  };

  const actionButton = (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      disabled={disabled}
      data-testid="session-batch-release"
      onClick={() => setConfirmOpen(true)}
    >
      结束会话
    </Button>
  );

  return (
    <>
      <BatchActionBar selectedCount={selectedCount} onClear={onClear}>
        <span className="text-xs text-muted-foreground">（{releasableCount} 个可结束）</span>
        {disabledReason ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex" tabIndex={0}>
                {actionButton}
              </span>
            </TooltipTrigger>
            <TooltipContent>{disabledReason}</TooltipContent>
          </Tooltip>
        ) : (
          actionButton
        )}
      </BatchActionBar>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`结束 ${releasableCount} 个会话？`}
        description={confirmDescription}
        cancelText="取消"
        confirmText="结束会话"
        destructive
        loading={batchRelease.isPending}
        onConfirm={handleConfirm}
        testId="session-confirm-batch-release"
      />

      <BatchResultDialog
        open={resultState.open}
        onOpenChange={(open) => setResultState((prev) => ({ ...prev, open }))}
        title="批量结束结果"
        succeededCount={resultState.succeededCount}
        failedCount={resultState.failedCount}
        failures={resultState.failures}
      />
    </>
  );
}
