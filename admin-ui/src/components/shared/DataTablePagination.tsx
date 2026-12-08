import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

export type DataTablePaginationProps = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  pageSizeOptions?: number[];
  testId?: string;
};

function buildPageWindow(page: number, totalPages: number): (number | 'ellipsis')[] {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, 'ellipsis', totalPages];
  if (page >= totalPages - 3)
    return [1, 'ellipsis', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  return [1, 'ellipsis', page - 1, page, page + 1, 'ellipsis', totalPages];
}

export function DataTablePagination({
  page,
  pageSize,
  total,
  totalPages,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 50, 100],
  testId,
}: DataTablePaginationProps) {
  const safeTotalPages = Math.max(1, totalPages);
  const [jumpInput, setJumpInput] = useState('');
  const pages = buildPageWindow(page, safeTotalPages);

  const handleJump = () => {
    const parsed = Number.parseInt(jumpInput, 10);
    if (!Number.isFinite(parsed)) return;
    const target = Math.min(Math.max(1, parsed), safeTotalPages);
    setJumpInput('');
    if (target !== page) onPageChange(target);
  };

  return (
    <div
      data-testid={testId}
      className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground"
    >
      <div className="hidden items-center gap-3 md:flex">
        <span className="tabular-nums">共 {formatNumber(total)} 条</span>
        <div className="flex items-center gap-1.5">
          <span>每页</span>
          <Select
            value={String(pageSize)}
            onValueChange={(val) => {
              onPageSizeChange(Number(val));
              onPageChange(1);
            }}
          >
            <SelectTrigger className="page-size h-8 w-20" data-testid="pagination-page-size" aria-label="每页条数">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {pageSizeOptions.map((opt) => (
                <SelectItem key={opt} value={String(opt)}>
                  {opt}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span>条</span>
        </div>
      </div>

      <div className="flex w-full items-center justify-between gap-2 md:w-auto md:justify-end">
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="hidden h-8 w-8 md:inline-flex"
          disabled={page <= 1}
          onClick={() => onPageChange(1)}
          aria-label="首页"
          data-testid="pagination-first"
        >
          <ChevronsLeft aria-hidden className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 px-2.5"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
          aria-label="上一页"
          data-testid="pagination-prev"
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />
          <span className="md:hidden">上一页</span>
        </Button>

        <div className="hidden items-center gap-1 md:flex">
          {pages.map((item, idx) =>
            item === 'ellipsis' ? (
              <span key={`e-${idx}`} className="px-1.5 text-muted-foreground">
                …
              </span>
            ) : (
              <Button
                key={item}
                type="button"
                variant={item === page ? 'default' : 'outline'}
                size="sm"
                className={cn('h-8 min-w-8 px-2 tabular-nums', item === page && 'pointer-events-none')}
                onClick={() => onPageChange(item)}
              >
                {item}
              </Button>
            )
          )}
        </div>

        <span className="tabular-nums text-foreground md:px-1">
          第 {page} / {safeTotalPages} 页
        </span>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 px-2.5"
          disabled={page >= safeTotalPages}
          onClick={() => onPageChange(Math.min(safeTotalPages, page + 1))}
          aria-label="下一页"
          data-testid="pagination-next"
        >
          <span className="md:hidden">下一页</span>
          <ChevronRight aria-hidden className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="hidden h-8 w-8 md:inline-flex"
          disabled={page >= safeTotalPages}
          onClick={() => onPageChange(safeTotalPages)}
          aria-label="末页"
          data-testid="pagination-last"
        >
          <ChevronsRight aria-hidden className="h-4 w-4" />
        </Button>

        <div className="hidden items-center gap-1.5 pl-2 lg:flex">
          <span>跳至</span>
          <Input
            type="text"
            inputMode="numeric"
            value={jumpInput}
            onChange={(event) => setJumpInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') handleJump();
            }}
            aria-label="跳转页码"
            data-testid="pagination-jump"
            className="h-8 w-14 px-2 text-center tabular-nums"
          />
          <span>页</span>
        </div>
      </div>
    </div>
  );
}
