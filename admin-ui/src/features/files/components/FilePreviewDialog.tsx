import { ChevronLeft, ChevronRight, ExternalLink, Image as ImageIcon } from 'lucide-react';
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { CopyButton } from '@/components/shared/CopyButton';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { formatBytes, formatDateTime } from '@/lib/format';
import { absoluteUrl, cn } from '@/lib/utils';
import type { FileListItem } from '../types';
import { getPreviewImages } from '../utils';

export type FilePreviewDialogProps = {
  files: FileListItem[];
  previewUrl: string | null;
  onPreviewChange: (url: string | null) => void;
};

export function FilePreviewDialog({ files, previewUrl, onPreviewChange }: FilePreviewDialogProps) {
  const images = useMemo(() => getPreviewImages(files), [files]);
  const open = previewUrl !== null && images.length > 0;

  const currentIndex = useMemo(() => {
    if (!previewUrl || images.length === 0) return 0;
    const found = images.findIndex((item) => item.url === previewUrl);
    return found >= 0 ? found : 0;
  }, [images, previewUrl]);

  const current = images[currentIndex] ?? null;
  const [zoomed, setZoomed] = useState(false);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>('loading');

  useEffect(() => {
    setZoomed(false);
    setStatus('loading');
  }, [current?.url]);

  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < images.length - 1;

  const goPrev = () => {
    if (!hasPrev) return;
    const prev = images[currentIndex - 1];
    if (prev) onPreviewChange(prev.url);
  };

  const goNext = () => {
    if (!hasNext) return;
    const next = images[currentIndex + 1];
    if (next) onPreviewChange(next.url);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goPrev();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      goNext();
    }
  };

  if (!open || !current) return null;

  const fullUrl = absoluteUrl(current.url);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onPreviewChange(null);
      }}
    >
      <DialogContent
        data-testid="files-preview"
        onKeyDown={handleKeyDown}
        className="flex max-h-[100dvh] w-full max-w-full flex-col gap-3 rounded-none p-4 sm:max-h-[92vh] sm:max-w-[800px] sm:rounded-lg sm:p-6"
      >
        <div className="min-w-0 pr-8">
          <DialogTitle
            data-testid="files-preview-title"
            className="truncate text-base font-semibold text-foreground"
            title={current.filename}
          >
            {current.filename}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span data-testid="files-preview-meta">
                {formatBytes(current.size)} · {formatDateTime(current.uploadedAt)}
              </span>
              <span data-testid="files-preview-pos" className="shrink-0 tabular-nums">
                {currentIndex + 1} / {images.length}
              </span>
            </div>
          </DialogDescription>
        </div>

        <div className="relative flex min-h-60 flex-1 items-center justify-center overflow-hidden rounded-md border bg-muted/40">
          <Button
            type="button"
            variant="secondary"
            size="icon"
            aria-label="上一张"
            data-testid="files-preview-prev"
            disabled={!hasPrev}
            onClick={goPrev}
            className="absolute left-3 z-10 hidden size-8 rounded-full shadow-sm md:inline-flex"
          >
            <ChevronLeft aria-hidden className="size-4" />
          </Button>

          <div
            data-testid="files-preview-img"
            onClick={() => {
              if (status === 'loaded') setZoomed((prev) => !prev);
            }}
            className={cn(
              'flex max-h-[70vh] w-full items-center justify-center p-2',
              status === 'loaded' ? (zoomed ? 'cursor-zoom-out overflow-auto' : 'cursor-zoom-in overflow-hidden') : ''
            )}
          >
            {status === 'loading' ? <Skeleton className="h-64 w-full max-w-md" /> : null}
            {status === 'error' ? (
              <div className="flex flex-col items-center gap-3 py-12 text-center">
                <ImageIcon aria-hidden className="size-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">图片加载失败</p>
                <Button asChild variant="outline" size="sm">
                  <a href={current.url} target="_blank" rel="noreferrer noopener">
                    <ExternalLink aria-hidden className="size-3.5" />
                    <span>打开</span>
                  </a>
                </Button>
              </div>
            ) : (
              <img
                src={current.url}
                alt={current.filename}
                onLoad={() => setStatus('loaded')}
                onError={() => setStatus('error')}
                className={cn(
                  status === 'loading' && 'sr-only',
                  zoomed ? 'max-h-none max-w-none' : 'max-h-[68vh] max-w-full object-contain'
                )}
              />
            )}
          </div>

          <Button
            type="button"
            variant="secondary"
            size="icon"
            aria-label="下一张"
            data-testid="files-preview-next"
            disabled={!hasNext}
            onClick={goNext}
            className="absolute right-3 z-10 hidden size-8 rounded-full shadow-sm md:inline-flex"
          >
            <ChevronRight aria-hidden className="size-4" />
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2 md:hidden">
            <Button type="button" variant="outline" size="sm" aria-label="上一张" disabled={!hasPrev} onClick={goPrev}>
              <ChevronLeft aria-hidden className="size-4" />
              <span>上一张</span>
            </Button>
            <Button type="button" variant="outline" size="sm" aria-label="下一张" disabled={!hasNext} onClick={goNext}>
              <span>下一张</span>
              <ChevronRight aria-hidden className="size-4" />
            </Button>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <CopyButton value={fullUrl} label="复制链接" testId="files-preview-copy" />
            <Button asChild variant="outline" size="sm">
              <a href={current.url} target="_blank" rel="noreferrer noopener" data-testid="files-preview-open">
                <ExternalLink aria-hidden className="size-3.5" />
                <span>打开</span>
              </a>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="files-preview-close"
              onClick={() => onPreviewChange(null)}
            >
              关闭
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
