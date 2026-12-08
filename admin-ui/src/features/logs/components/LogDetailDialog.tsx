import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { CopyButton } from '@/components/shared/CopyButton';
import { KeyValueList } from '@/components/shared/KeyValueList';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { formatDateTime } from '@/lib/format';
import type { LogListItem } from '../types';
import { formatLogDetails } from '../utils';
import { LogOperatorCell } from './LogOperatorCell';

export type LogDetailDialogProps = {
  open: boolean;
  log: LogListItem | null;
  onOpenChange: (open: boolean) => void;
};

export function LogDetailDialog({ open, log, onOpenChange }: LogDetailDialogProps) {
  const contentRef = useRef<HTMLDivElement>(null);

  if (!log) return null;

  const detailsText = formatLogDetails(log.details);
  const hasDetails = detailsText.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        data-testid="logs-detail-dialog"
        className="max-w-2xl"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const closeBtn = contentRef.current?.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]');
          closeBtn?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>操作日志详情</DialogTitle>
          <DialogDescription className="sr-only">查看操作日志的基本信息与附加详情 JSON</DialogDescription>
        </DialogHeader>

        <KeyValueList
          items={[
            { label: '时间', value: <span className="tabular-nums">{formatDateTime(log.created_at)}</span> },
            { label: '操作人', value: <LogOperatorCell log={log} /> },
            { label: '操作类型', value: log.action || '未知操作' },
            {
              label: '目标用户',
              value:
                log.target_user_id !== null ? (
                  <Link
                    to={`/users?user=${log.target_user_id}`}
                    onClick={() => onOpenChange(false)}
                    className="text-primary hover:underline"
                  >
                    用户 #{log.target_user_id}
                  </Link>
                ) : (
                  '—'
                ),
            },
            {
              label: '日志 ID',
              value: (
                <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                  <span>{log.id}</span>
                  <CopyButton value={String(log.id)} testId="logs-copy-id" />
                </span>
              ),
            },
          ]}
        />

        <div className="space-y-2 border-t pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-foreground">详情</h3>
            {hasDetails ? <CopyButton value={detailsText} label="复制 JSON" testId="logs-copy-json" /> : null}
          </div>

          {hasDetails ? (
            <ScrollArea className="max-h-[50vh] rounded-lg border bg-muted/40">
              <pre
                data-testid="logs-details-json"
                className="overflow-x-auto p-3 font-mono text-[13px] leading-5 text-foreground"
              >
                <code>{detailsText}</code>
              </pre>
            </ScrollArea>
          ) : (
            <p className="text-sm text-muted-foreground">这条日志没有附加详情</p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
