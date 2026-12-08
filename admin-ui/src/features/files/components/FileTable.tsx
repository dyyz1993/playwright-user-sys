import type { ColumnDef } from '@tanstack/react-table';
import { ExternalLink, Inbox, Link as LinkIcon, MoreVertical } from 'lucide-react';
import { useMemo } from 'react';
import { toast } from 'sonner';
import { CopyButton } from '@/components/shared/CopyButton';
import { DataTable } from '@/components/shared/DataTable';
import { EmptyState } from '@/components/shared/EmptyState';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatBytes, formatDateTime } from '@/lib/format';
import { absoluteUrl } from '@/lib/utils';
import type { FileListItem } from '../types';
import { sortFilesByUploadedAt } from '../utils';
import { FileThumb } from './FileThumb';

export type FileTableProps = {
  files: FileListItem[];
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
  onRetry: () => void;
  onPreview: (file: FileListItem, trigger: HTMLButtonElement | null) => void;
};

const noopSort = () => undefined;
const noopSelect = () => undefined;

async function copyFileUrl(url: string) {
  try {
    await navigator.clipboard.writeText(absoluteUrl(url));
    toast.success('已复制');
  } catch {
    toast.error('复制失败，请手动复制');
  }
}

export function FileTable({ files, isPending, isRefetching, error, onRetry, onPreview }: FileTableProps) {
  const sorted = useMemo(() => sortFilesByUploadedAt(files), [files]);

  const columns = useMemo<ColumnDef<FileListItem, unknown>[]>(
    () => [
      {
        id: 'filename',
        header: '文件名',
        enableSorting: false,
        meta: { className: 'px-2 whitespace-normal md:px-4 md:whitespace-nowrap' },
        cell: ({ row }) => {
          const file = row.original;
          return (
            <div className="flex min-w-0 max-w-[148px] items-center gap-2 md:max-w-none md:gap-3">
              <FileThumb file={file} onPreview={onPreview} />
              <span
                className="min-w-0 font-mono text-xs text-foreground line-clamp-2 break-all md:line-clamp-none md:truncate md:break-normal"
                title={file.filename}
              >
                {file.filename}
              </span>
            </div>
          );
        },
      },
      {
        id: 'size',
        header: '大小',
        enableSorting: false,
        meta: { className: 'whitespace-nowrap text-right tabular-nums px-1.5 w-16 md:px-4 md:w-28' },
        cell: ({ row }) => <span className="text-xs text-muted-foreground">{formatBytes(row.original.size)}</span>,
      },
      {
        id: 'uploadedAt',
        header: '上传时间',
        enableSorting: false,
        meta: { className: 'px-1.5 w-[86px] whitespace-normal leading-tight md:px-4 md:w-44 md:whitespace-nowrap' },
        cell: ({ row }) => (
          <span className="block text-xs tabular-nums text-muted-foreground">
            {formatDateTime(row.original.uploadedAt)}
          </span>
        ),
      },
      {
        id: 'actions',
        header: () => <span className="block text-right">操作</span>,
        enableSorting: false,
        meta: { className: 'hidden md:table-cell md:w-44 text-right whitespace-nowrap' },
        cell: ({ row }) => {
          const file = row.original;
          return (
            <div className="inline-flex items-center justify-end gap-1">
              <CopyButton value={absoluteUrl(file.url)} label="复制链接" testId="files-row-copy" />
              <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs">
                <a href={file.url} target="_blank" rel="noreferrer noopener" data-testid="files-row-open">
                  <ExternalLink aria-hidden className="size-3.5" />
                  <span>打开</span>
                </a>
              </Button>
            </div>
          );
        },
      },
      {
        id: 'mobile-more',
        header: () => <span className="sr-only">更多</span>,
        enableSorting: false,
        meta: { className: 'w-9 px-1 text-right md:hidden' },
        cell: ({ row }) => {
          const file = row.original;
          return (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="更多">
                  <MoreVertical aria-hidden className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  data-testid="files-row-copy"
                  onSelect={() => {
                    void copyFileUrl(file.url);
                  }}
                >
                  <LinkIcon aria-hidden className="size-3.5" />
                  <span>复制链接</span>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a href={file.url} target="_blank" rel="noreferrer noopener" data-testid="files-row-open">
                    <ExternalLink aria-hidden className="size-3.5" />
                    <span>打开</span>
                  </a>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          );
        },
      },
    ],
    [onPreview]
  );

  const containerTestId = isPending
    ? 'files-table-skeleton'
    : error
      ? 'files-table-error'
      : sorted.length === 0
        ? 'files-table-empty'
        : 'files-table';

  if (!isPending && !error && sorted.length === 0) {
    return (
      <div data-testid={containerTestId} className="rounded-lg border bg-card">
        <EmptyState icon={Inbox} title="还没有上传文件" description="在上面的区域选择或拖入文件" />
      </div>
    );
  }

  return (
    <div data-testid={containerTestId}>
      <DataTable
        columns={columns}
        data={sorted}
        getRowId={(row) => row.url}
        isPending={isPending}
        error={error}
        errorTitle="文件列表加载失败"
        onRetry={onRetry}
        emptyTitle="还没有上传文件"
        emptyDescription="在上面的区域选择或拖入文件"
        sort={null}
        onSortChange={noopSort}
        selectedIds={[]}
        onSelectedIdsChange={noopSelect}
        isRefetching={isRefetching}
      />
    </div>
  );
}
