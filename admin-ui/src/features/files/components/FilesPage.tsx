import { useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useRuntimeConfig } from '@/api/queries';
import { AppPage } from '@/components/shared/AppPage';
import { Button } from '@/components/ui/button';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useFileList, useUploadFileMutation } from '../api';
import type { FileListItem, UploadTask } from '../types';
import { formatTooLargeMessage, isFileTooLarge, sortFilesByUploadedAt, toUploadErrorMessage } from '../utils';
import { FilePreviewDialog } from './FilePreviewDialog';
import { FileTable } from './FileTable';
import { UploadTaskPanel } from './UploadTaskPanel';
import { UploadZone } from './UploadZone';

export default function FilesPage() {
  const queryClient = useQueryClient();
  const { data: config } = useRuntimeConfig();
  const maxUploadBytes = config?.limits?.maxUploadBytes ?? null;

  const { data: files = [], isPending, isRefetching, error, refetch } = useFileList();
  const uploadMutation = useUploadFileMutation();

  const [task, setTask] = useState<UploadTask | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const lastFileRef = useRef<File | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const previewTriggerRef = useRef<HTMLButtonElement | null>(null);

  const isUploading = task?.status === 'uploading';
  const sortedFiles = useMemo(() => sortFilesByUploadedAt(files), [files]);

  const startUpload = useCallback(
    async (file: File) => {
      lastFileRef.current = file;
      if (isFileTooLarge(file.size, maxUploadBytes)) {
        const message = formatTooLargeMessage(maxUploadBytes);
        setTask({
          fileName: file.name,
          fileSize: file.size,
          status: 'error',
          loaded: 0,
          progress: 0,
          errorMessage: message,
          canRetry: false,
        });
        toast.error(`上传失败：${message}`, { duration: 6000 });
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setTask({
        fileName: file.name,
        fileSize: file.size,
        status: 'uploading',
        loaded: 0,
        progress: 0,
      });

      try {
        const result = await uploadMutation.mutateAsync({
          file,
          signal: controller.signal,
          onProgress: ({ loaded, total }) => {
            setTask((prev) => {
              if (!prev || prev.status !== 'uploading') return prev;
              const progress = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : -1;
              return { ...prev, loaded, progress };
            });
          },
        });
        abortRef.current = null;
        setTask({
          fileName: file.name,
          fileSize: file.size,
          status: 'success',
          loaded: file.size,
          progress: 100,
          result: { url: result.url, size: result.size },
        });
        toast.success('上传成功');
      } catch (err) {
        abortRef.current = null;
        const message = toUploadErrorMessage(err, maxUploadBytes);
        if (message === null) {
          setTask(null);
          return;
        }
        setTask({
          fileName: file.name,
          fileSize: file.size,
          status: 'error',
          loaded: 0,
          progress: 0,
          errorMessage: message,
          canRetry: true,
        });
        toast.error(`上传失败：${message}`, { duration: 6000 });
      }
    },
    [maxUploadBytes, uploadMutation]
  );

  const handleFilePicked = useCallback(
    (file: File, totalSelected: number) => {
      if (isUploading) {
        toast.warning('有文件正在上传，请等它完成');
        return;
      }
      if (totalSelected > 1) {
        toast.warning(`一次只能上传一个文件，已选择 ${file.name}`);
      }
      void startUpload(file);
    },
    [isUploading, startUpload]
  );

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setTask(null);
  }, []);

  const handleRetry = useCallback(() => {
    if (lastFileRef.current) {
      void startUpload(lastFileRef.current);
    }
  }, [startUpload]);

  const handleDismiss = useCallback(() => {
    setTask(null);
  }, []);

  const handleRefresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['files'] });
  }, [queryClient]);

  const handlePreview = useCallback((file: FileListItem, trigger: HTMLButtonElement | null) => {
    previewTriggerRef.current = trigger;
    setPreviewUrl(file.url);
  }, []);

  const handlePreviewChange = useCallback((nextUrl: string | null) => {
    setPreviewUrl(nextUrl);
    if (nextUrl === null) {
      window.setTimeout(() => previewTriggerRef.current?.focus(), 0);
    }
  }, []);

  const description =
    typeof maxUploadBytes === 'number' && Number.isFinite(maxUploadBytes) && maxUploadBytes > 0
      ? `上传文件并获取访问链接；单个文件不超过 ${formatBytes(maxUploadBytes)}`
      : '上传文件并获取访问链接';

  return (
    <AppPage title="文件管理" description={description}>
      <UploadZone disabled={isUploading} maxUploadBytes={maxUploadBytes} onFilePicked={handleFilePicked} />

      {task ? (
        <UploadTaskPanel task={task} onCancel={handleCancel} onRetry={handleRetry} onDismiss={handleDismiss} />
      ) : null}

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-foreground">已上传文件（{sortedFiles.length}）</h2>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="刷新"
            data-testid="files-refresh"
            disabled={isRefetching}
            onClick={handleRefresh}
          >
            <RotateCw aria-hidden className={cn('size-4', isRefetching && 'animate-spin')} />
          </Button>
        </div>

        <FileTable
          files={sortedFiles}
          isPending={isPending}
          isRefetching={isRefetching}
          error={error}
          onRetry={() => void refetch()}
          onPreview={handlePreview}
        />
      </section>

      <FilePreviewDialog files={sortedFiles} previewUrl={previewUrl} onPreviewChange={handlePreviewChange} />
    </AppPage>
  );
}
