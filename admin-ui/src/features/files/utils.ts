import { ApiError } from '@/api/errors';
import { formatBytes } from '@/lib/format';
import {
  DEFAULT_FILE_ICON,
  FILE_ICON_BY_EXTENSION,
  IMAGE_EXTENSIONS,
  THUMBNAIL_MAX_BYTES,
  UPLOAD_ERROR_MESSAGE,
  type FileTypeIcon,
} from './constants';
import type { FileListItem } from './types';

export type FileThumbnail =
  | { kind: 'image'; src: string }
  | { kind: 'image-large'; icon: 'Image' }
  | { kind: 'icon'; icon: FileTypeIcon };

export function sortFilesByUploadedAt(files: FileListItem[]): FileListItem[] {
  return [...files].sort((a, b) => {
    const ta = Date.parse(a.uploadedAt);
    const tb = Date.parse(b.uploadedAt);
    if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
    if (Number.isNaN(ta)) return 1;
    if (Number.isNaN(tb)) return -1;
    return tb - ta;
  });
}

export function isFileTooLarge(size: number, maxUploadBytes: number | null | undefined): boolean {
  if (typeof maxUploadBytes !== 'number' || !Number.isFinite(maxUploadBytes) || maxUploadBytes <= 0) {
    return false;
  }
  return size > maxUploadBytes;
}

export function formatTooLargeMessage(maxUploadBytes: number | null | undefined): string {
  if (typeof maxUploadBytes === 'number' && Number.isFinite(maxUploadBytes) && maxUploadBytes > 0) {
    return `文件大小超过限制（${formatBytes(maxUploadBytes)}），请压缩后再上传`;
  }
  return '文件大小超过限制，请压缩后再上传';
}

export function toUploadErrorMessage(error: unknown, maxUploadBytes: number | null | undefined): string | null {
  if (error instanceof ApiError) {
    if (error.status === 0 && error.message === '上传已取消') return null;
    if (error.status === 0) return error.message || '网络连接失败，请检查网络后重试';
    if (error.status === 413) {
      return error.message && !error.message.startsWith('上传失败（')
        ? error.message
        : formatTooLargeMessage(maxUploadBytes);
    }
    const raw = error.message?.trim() ?? '';
    const isGeneric = raw === '' || raw.startsWith('上传失败（');
    if (!isGeneric) {
      if (error.status === 400 && raw.includes('文件大小超过限制') && !raw.includes('请压缩后再上传')) {
        return `${raw}，请压缩后再上传`;
      }
      return raw;
    }
    return UPLOAD_ERROR_MESSAGE[error.status] ?? `上传失败（HTTP ${error.status}）`;
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  return '网络连接失败，请检查网络后重试';
}

function isImageExtension(ext: string): boolean {
  return (IMAGE_EXTENSIONS as readonly string[]).includes(ext);
}

/** 安全前提：url 必须是「/uploads/ 开头 + 恰好一段文件名」的相对地址 */
export function isSafeUploadUrl(url: string): boolean {
  return /^\/uploads\/[^/?#\\]+$/.test(url);
}

/** 扩展名一律小写；优先从 url（/uploads/<落盘名>）取，取不到再看 filename */
export function getFileExtension(url: string, filename: string): string {
  const name = isSafeUploadUrl(url) ? url.slice('/uploads/'.length) : '';
  const fromUrl = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  const fromName = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1) : '';
  return (fromUrl || fromName).toLowerCase();
}

export function getFileThumbnail(file: Pick<FileListItem, 'filename' | 'url' | 'size'>): FileThumbnail {
  const ext = getFileExtension(file.url, file.filename);
  if (!isSafeUploadUrl(file.url) || !isImageExtension(ext)) {
    return { kind: 'icon', icon: FILE_ICON_BY_EXTENSION[ext] ?? DEFAULT_FILE_ICON };
  }
  if (file.size > THUMBNAIL_MAX_BYTES) return { kind: 'image-large', icon: 'Image' };
  return { kind: 'image', src: file.url };
}

/** 预览对话框里的图片序列：当前列表里按顺序的全部图片（含大图和 SVG，不限 8 MB） */
export function getPreviewImages(files: FileListItem[]): FileListItem[] {
  return files.filter((f) => isSafeUploadUrl(f.url) && isImageExtension(getFileExtension(f.url, f.filename)));
}
