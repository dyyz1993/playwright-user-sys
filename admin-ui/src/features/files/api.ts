import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import { uploadWithProgress, type UploadProgress } from '@/api/upload';
import type { FileListItem, UploadResult } from './types';

function normalizeFileItem(raw: { filename?: string; url?: string; size?: number; uploadedAt?: string }): FileListItem {
  return {
    filename: raw.filename ?? '',
    url: raw.url ?? '',
    size: typeof raw.size === 'number' ? raw.size : 0,
    uploadedAt: raw.uploadedAt ?? '',
  };
}

export function useFileList() {
  return useQuery({
    queryKey: ['files'],
    queryFn: async ({ signal }): Promise<FileListItem[]> => {
      const { data, error, response } = await client.GET('/api/files', { signal });
      if (error) throw toApiError(response, error);
      const list = Array.isArray(data?.data) ? data.data : [];
      return list.map(normalizeFileItem);
    },
  });
}

export type UploadFileVariables = {
  file: File;
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
};

export function useUploadFileMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ file, onProgress, signal }: UploadFileVariables): Promise<UploadResult> => {
      const formData = new FormData();
      formData.append('file', file);
      const raw = (await uploadWithProgress('/api/files/upload', formData, {
        onProgress,
        signal,
      })) as Partial<UploadResult> | undefined;
      return {
        filename: raw?.filename ?? file.name,
        savedFilename: raw?.savedFilename ?? file.name,
        url: raw?.url ?? '',
        mimetype: raw?.mimetype ?? file.type,
        size: typeof raw?.size === 'number' ? raw.size : file.size,
      };
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['files'] });
    },
  });
}
