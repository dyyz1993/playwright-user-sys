import { ApiError } from './errors';

export type UploadProgress = { loaded: number; total: number };

/** multipart 上传，带进度和取消；失败时抛 ApiError（优先用后端的 error 文案） */
export function uploadWithProgress(
  path: string,
  body: FormData,
  options: { onProgress?: (progress: UploadProgress) => void; signal?: AbortSignal } = {}
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', path);
    request.responseType = 'json';
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) options.onProgress?.({ loaded: event.loaded, total: event.total });
    };
    request.onerror = () => reject(new ApiError(0, '网络连接失败，请检查网络后重试'));
    request.onabort = () => reject(new ApiError(0, '上传已取消'));
    request.onload = () => {
      const payload = (request.response ?? {}) as { success?: boolean; error?: string; data?: unknown };
      if (request.status >= 200 && request.status < 300 && payload.success !== false) {
        resolve(payload.data);
        return;
      }
      reject(
        new ApiError(
          request.status,
          typeof payload.error === 'string' ? payload.error : `上传失败（${request.status}）`
        )
      );
    };
    options.signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.send(body);
  });
}
