import { CircleAlert, CircleCheck, CircleX, ExternalLink, LoaderCircle } from 'lucide-react';
import { CopyButton } from '@/components/shared/CopyButton';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { formatBytes, formatPercent } from '@/lib/format';
import { absoluteUrl } from '@/lib/utils';
import { UPLOAD_TASK_STATUS_LABEL } from '../constants';
import type { UploadTask } from '../types';

export type UploadTaskPanelProps = {
  task: UploadTask;
  onCancel: () => void;
  onRetry: () => void;
  onDismiss: () => void;
};

export function UploadTaskPanel({ task, onCancel, onRetry, onDismiss }: UploadTaskPanelProps) {
  const statusLabel = UPLOAD_TASK_STATUS_LABEL[task.status];

  if (task.status === 'uploading') {
    const knownTotal = task.progress >= 0;
    const sizeText = knownTotal
      ? `${formatBytes(task.loaded)} / ${formatBytes(task.fileSize)}`
      : formatBytes(task.loaded);

    return (
      <div
        data-testid="files-upload-task"
        className="flex flex-col gap-3 rounded-lg border bg-card px-4 py-3 md:flex-row md:items-center md:justify-between"
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin text-primary" />
          <span className="shrink-0 font-medium text-foreground">{statusLabel}</span>
          <span className="truncate font-mono text-xs text-foreground" title={task.fileName}>
            {task.fileName}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">{sizeText}</span>
        </div>
        <div className="flex items-center gap-3 md:min-w-64">
          <div className="flex flex-1 items-center gap-2">
            {knownTotal ? (
              <Progress value={task.progress} aria-label={`${task.fileName} 上传进度`} className="h-2 flex-1" />
            ) : (
              <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-primary/20">
                <div className="h-full w-1/3 animate-pulse rounded-full bg-primary" />
              </div>
            )}
            {knownTotal ? (
              <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                {formatPercent(task.progress)}
              </span>
            ) : null}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="取消上传"
            data-testid="files-upload-cancel"
            onClick={onCancel}
          >
            取消
          </Button>
        </div>
      </div>
    );
  }

  if (task.status === 'success' && task.result) {
    const fullUrl = absoluteUrl(task.result.url);
    return (
      <div
        data-testid="files-upload-task"
        className="flex flex-col gap-3 rounded-lg border bg-card px-4 py-3 md:flex-row md:items-center md:justify-between"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
          <span className="shrink-0 font-medium text-foreground">{statusLabel}</span>
          <span className="truncate font-mono text-xs text-foreground" title={task.fileName}>
            {task.fileName}
          </span>
          <span className="truncate font-mono text-xs text-muted-foreground" title={fullUrl}>
            {fullUrl}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <CopyButton value={fullUrl} label="复制链接" testId="files-upload-copy" />
          <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs">
            <a href={task.result.url} target="_blank" rel="noreferrer noopener" data-testid="files-upload-open">
              <ExternalLink aria-hidden className="size-3.5" />
              <span>打开</span>
            </a>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="files-upload-task"
      className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-card px-4 py-3 md:flex-row md:items-center md:justify-between"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        {task.canRetry === false ? (
          <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
        ) : (
          <CircleX aria-hidden className="size-4 shrink-0 text-destructive" />
        )}
        <span className="shrink-0 font-medium text-destructive">{statusLabel}</span>
        <span className="truncate font-mono text-xs text-foreground" title={task.fileName}>
          {task.fileName}
        </span>
        {task.errorMessage ? <span className="text-xs text-destructive">{task.errorMessage}</span> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {task.canRetry !== false ? (
          <Button type="button" variant="outline" size="sm" data-testid="files-upload-retry" onClick={onRetry}>
            重试
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="sm" data-testid="files-upload-dismiss" onClick={onDismiss}>
          移除
        </Button>
      </div>
    </div>
  );
}
