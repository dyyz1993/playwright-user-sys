import { CircleCheck, Info, TriangleAlert } from 'lucide-react';
import { useRef } from 'react';
import { CopyButton } from '@/components/shared/CopyButton';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatBytes } from '@/lib/format';
import type { CleanupResult } from '../types';
import { buildCleanupSummary } from '../utils';

export type StorageCleanupResultDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedCount: number;
  result: CleanupResult | null;
};

export function StorageCleanupResultDialog({
  open,
  onOpenChange,
  selectedCount,
  result,
}: StorageCleanupResultDialogProps) {
  const doneRef = useRef<HTMLButtonElement>(null);

  if (!result) return null;

  const summary = buildCleanupSummary(selectedCount, result);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        data-testid="storage-cleanup-result"
        className="sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          doneRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {!summary.isEmpty ? <CircleCheck aria-hidden className="h-5 w-5 shrink-0 text-success-text" /> : null}
            <span>{summary.title}</span>
          </DialogTitle>
          {summary.isEmpty ? (
            <DialogDescription>{summary.summaryText}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{summary.summaryText}</DialogDescription>
          )}
        </DialogHeader>

        {!summary.isEmpty ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">{summary.summaryText}</p>
              <CopyButton value={summary.copyText} label="复制结果" testId="storage-cleanup-result-copy" />
            </div>

            <div className="max-h-72 overflow-y-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>用户</TableHead>
                    <TableHead className="text-right">释放空间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.details.map((item) => (
                    <TableRow key={item.userId}>
                      <TableCell className="font-medium">{item.username}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatBytes(item.freedSpace)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {summary.activeSkippedNote ? (
              <div className="flex items-start gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-xs leading-relaxed text-foreground">
                <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-info-text" />
                <span>{summary.activeSkippedNote}</span>
              </div>
            ) : null}

            {summary.skippedMachinesNote ? (
              <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs leading-relaxed text-foreground">
                <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />
                <span>{summary.skippedMachinesNote}</span>
              </div>
            ) : null}

            {summary.unfreedNote ? (
              <div className="flex items-start gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-xs leading-relaxed text-foreground">
                <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-info-text" />
                <span>{summary.unfreedNote}</span>
              </div>
            ) : null}
          </div>
        ) : null}

        <DialogFooter>
          <Button ref={doneRef} type="button" onClick={() => onOpenChange(false)}>
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
