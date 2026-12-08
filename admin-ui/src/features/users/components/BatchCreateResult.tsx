import { CircleCheck, CircleX, Copy, Download, LoaderCircle, Square, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDate } from '@/lib/format';
import type { BatchCreateRow } from '../types';
import { buildBatchCopyLine, buildBatchCreateCsv } from '../utils';

export type BatchCreateResultProps = {
  phase: 'running' | 'result';
  total: number;
  currentUsername: string | null;
  rows: BatchCreateRow[];
  stopped: boolean;
  stopping: boolean;
  onStop: () => void;
  onClose: () => void;
};

export function BatchCreateResult({
  phase,
  total,
  currentUsername,
  rows,
  stopped,
  stopping,
  onStop,
  onClose,
}: BatchCreateResultProps) {
  const succeededRows = rows.filter((r) => r.ok);
  const succeeded = succeededRows.length;
  const failed = rows.length - succeeded;
  const skipped = Math.max(0, total - rows.length);

  const handleCopyLine = async (row: BatchCreateRow) => {
    try {
      await navigator.clipboard.writeText(buildBatchCopyLine(row));
      toast.success('已复制');
    } catch {
      toast.error('复制失败，请手动复制');
    }
  };

  const handleCopyAll = async () => {
    if (succeededRows.length === 0) return;
    try {
      const text = succeededRows.map(buildBatchCopyLine).join('\n');
      await navigator.clipboard.writeText(text);
      toast.success('已复制');
    } catch {
      toast.error('复制失败，请手动复制');
    }
  };

  const handleDownloadCsv = () => {
    if (succeededRows.length === 0) return;
    const csv = `\uFEFF${buildBatchCreateCsv(rows)}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `users_batch_${formatDate(new Date())}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  if (phase === 'running') {
    const activeIndex = Math.min(rows.length + 1, total);
    const percent = total > 0 ? Math.round((rows.length / total) * 100) : 0;

    return (
      <div className="space-y-4">
        <div className="space-y-2">
          <p
            data-testid="users-batch-create-progress"
            data-done={String(rows.length)}
            data-total={String(total)}
            className="text-sm font-medium text-foreground tabular-nums"
          >
            正在创建 {activeIndex} / {total}
          </p>
          <Progress value={percent} aria-label="批量创建进度" />
        </div>

        <ul className="max-h-64 space-y-1.5 overflow-y-auto rounded-md border p-3 text-sm">
          {rows.map((row) => (
            <li
              key={row.username}
              data-testid="users-batch-create-row"
              data-username={row.username}
              data-result={row.ok ? 'success' : 'failed'}
              className="flex items-center justify-between gap-2"
            >
              <span className="flex min-w-0 items-center gap-2">
                {row.ok ? (
                  <CircleCheck aria-hidden className="h-4 w-4 shrink-0 text-success" />
                ) : (
                  <CircleX aria-hidden className="h-4 w-4 shrink-0 text-destructive" />
                )}
                <span className="truncate font-mono text-xs">{row.username}</span>
              </span>
              <span className={row.ok ? 'text-xs text-success-text' : 'text-xs text-destructive-text'}>
                {row.ok ? '创建成功' : row.error}
              </span>
            </li>
          ))}
          {currentUsername && rows.length < total ? (
            <li className="flex items-center justify-between gap-2 text-muted-foreground">
              <span className="flex min-w-0 items-center gap-2">
                <LoaderCircle aria-hidden className="h-4 w-4 shrink-0 animate-spin" />
                <span className="truncate font-mono text-xs">{currentUsername}</span>
              </span>
              <span className="text-xs">…</span>
            </li>
          ) : null}
        </ul>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            data-testid="users-batch-create-stop"
            disabled={stopping}
            onClick={onStop}
          >
            <Square aria-hidden className="h-3.5 w-3.5" />
            停止
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <div
      data-testid="users-batch-create-result"
      data-succeeded={String(succeeded)}
      data-failed={String(failed)}
      data-skipped={String(skipped)}
      className="space-y-4"
    >
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        {failed === 0 && !stopped ? (
          <CircleCheck aria-hidden className="h-4 w-4 text-success" />
        ) : (
          <TriangleAlert aria-hidden className="h-4 w-4 text-warning" />
        )}
        <span>
          {stopped
            ? `已停止：成功 ${succeeded} 个，失败 ${failed} 个，未创建 ${skipped} 个`
            : `创建完成：成功 ${succeeded} 个，失败 ${failed} 个`}
        </span>
      </div>

      <Alert className="border-warning/30 bg-warning/10 text-warning-text">
        <TriangleAlert aria-hidden className="h-4 w-4" />
        <AlertDescription className="text-warning-text">
          初始密码只显示这一次。API Key 之后可以在用户详情里点「显示」再次查看。
        </AlertDescription>
      </Alert>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="users-batch-create-copy-all"
          disabled={succeeded === 0}
          onClick={() => void handleCopyAll()}
        >
          <Copy aria-hidden className="h-3.5 w-3.5" />
          复制全部成功的
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="users-batch-create-download"
          disabled={succeeded === 0}
          onClick={handleDownloadCsv}
        >
          <Download aria-hidden className="h-3.5 w-3.5" />
          下载 CSV
        </Button>
      </div>

      <div className="max-h-72 overflow-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>用户名</TableHead>
              <TableHead>初始密码</TableHead>
              <TableHead>API Key</TableHead>
              <TableHead>结果</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={row.username}
                data-testid="users-batch-create-row"
                data-username={row.username}
                data-result={row.ok ? 'success' : 'failed'}
                className={row.ok ? undefined : 'bg-destructive/10 text-destructive-text'}
              >
                <TableCell className="font-mono text-xs whitespace-nowrap">{row.username}</TableCell>
                <TableCell className="font-mono text-xs whitespace-nowrap">
                  {row.ok ? (row.password ?? '—') : '—'}
                </TableCell>
                <TableCell className="max-w-[180px] truncate font-mono text-xs">
                  {row.ok ? (row.apiKey ?? '—') : '—'}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {row.ok ? (
                    <div className="inline-flex items-center gap-2">
                      <span className="text-xs text-success-text">成功</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-xs"
                        data-testid="users-batch-create-row-copy"
                        onClick={() => void handleCopyLine(row)}
                      >
                        <Copy aria-hidden className="h-3 w-3" />
                        复制
                      </Button>
                    </div>
                  ) : (
                    <span className="text-xs text-destructive-text">{row.error}</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <DialogFooter>
        <Button type="button" data-testid="users-batch-create-close" onClick={onClose}>
          完成
        </Button>
      </DialogFooter>
    </div>
  );
}
