import { FileUp } from 'lucide-react';
import { useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from 'react';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';

export type UploadZoneProps = {
  disabled?: boolean;
  maxUploadBytes?: number | null;
  onFilePicked: (file: File, totalSelected: number) => void;
};

export function UploadZone({ disabled = false, maxUploadBytes, onFilePicked }: UploadZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const openPicker = () => {
    if (disabled) return;
    inputRef.current?.click();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openPicker();
    }
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (fileList && fileList.length > 0) {
      const first = fileList[0];
      if (first) onFilePicked(first, fileList.length);
    }
    event.target.value = '';
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!disabled && !dragging) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const fileList = event.dataTransfer?.files;
    if (fileList && fileList.length > 0) {
      const first = fileList[0];
      if (first) onFilePicked(first, fileList.length);
    }
  };

  const hasLimit = typeof maxUploadBytes === 'number' && Number.isFinite(maxUploadBytes) && maxUploadBytes > 0;

  return (
    <>
      {/* 隐藏的文件输入框放在上传区（role="button"）外面：role=button 里嵌交互控件是 axe
          nested-interactive；aria-hidden 让它不进无障碍树，可读名称由上传区的可见文字承担 */}
      <input
        ref={inputRef}
        type="file"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="files-upload-input"
        className="sr-only"
        onChange={handleChange}
      />
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        data-testid="files-upload-zone"
        onClick={openPicker}
        onKeyDown={handleKeyDown}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          'flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
          disabled
            ? 'cursor-not-allowed border-border bg-muted/40 text-muted-foreground'
            : dragging
              ? 'cursor-pointer border-primary bg-primary/5'
              : 'cursor-pointer border-border bg-card hover:border-foreground/30'
        )}
      >
        <FileUp aria-hidden className="size-6 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">{disabled ? '上传中…' : '点击选择文件，或把文件拖到这里'}</p>
        {hasLimit ? (
          <p className="text-xs text-muted-foreground">单个文件不超过 {formatBytes(maxUploadBytes)}</p>
        ) : null}
      </div>
    </>
  );
}
