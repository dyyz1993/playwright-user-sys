import { File, FileArchive, FileJson, FileSpreadsheet, FileText, Image as ImageIcon } from 'lucide-react';
import { useState, type ComponentType } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FileTypeIcon } from '../constants';
import type { FileListItem } from '../types';
import { getFileThumbnail } from '../utils';

export type FileThumbProps = {
  file: FileListItem;
  onPreview: (file: FileListItem, trigger: HTMLButtonElement | null) => void;
};

const ICON_MAP: Record<FileTypeIcon, ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = {
  FileJson,
  FileSpreadsheet,
  FileArchive,
  FileText,
  File,
};

const BOX_CLASS =
  'flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted text-neutral-text md:size-10';

export function FileThumb({ file, onPreview }: FileThumbProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const thumb = getFileThumbnail(file);

  if (thumb.kind === 'icon') {
    const Icon = ICON_MAP[thumb.icon];
    return (
      <span aria-hidden="true" className={BOX_CLASS}>
        <Icon aria-hidden className="size-5" />
      </span>
    );
  }

  if (thumb.kind === 'image-large') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-testid="files-thumb"
            data-kind="image-large"
            aria-label={`预览 ${file.filename}`}
            onClick={(event) => onPreview(file, event.currentTarget)}
            className={`${BOX_CLASS} cursor-pointer transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
          >
            <ImageIcon aria-hidden className="size-5" />
          </button>
        </TooltipTrigger>
        <TooltipContent>图片超过 8 MB，不加载缩略图</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <button
      type="button"
      data-testid="files-thumb"
      data-kind="image"
      aria-label={`预览 ${file.filename}`}
      onClick={(event) => onPreview(file, event.currentTarget)}
      className={`${BOX_CLASS} cursor-pointer transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
    >
      {imgFailed ? (
        <ImageIcon aria-hidden className="size-5" />
      ) : (
        <img
          src={thumb.src}
          alt={file.filename}
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
          className="size-full object-cover"
        />
      )}
    </button>
  );
}
