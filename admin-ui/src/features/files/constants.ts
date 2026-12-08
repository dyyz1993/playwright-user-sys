import type { UploadTaskStatus } from './types';

export type FileTypeIcon = 'FileJson' | 'FileSpreadsheet' | 'FileArchive' | 'FileText' | 'File';

/** 缩略格里加载原图的大小上限：超过就不加载，缩略格显示 Image 图标（点开预览不受影响） */
export const THUMBNAIL_MAX_BYTES = 8 * 1024 * 1024;

/** 能出缩略图的图片扩展名（小写、不含点） */
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico'] as const;

/** 非图片的扩展名 → 类型图标；表里没有的扩展名用 DEFAULT_FILE_ICON */
export const FILE_ICON_BY_EXTENSION: Record<string, FileTypeIcon> = {
  json: 'FileJson',
  jsonl: 'FileJson',
  ndjson: 'FileJson',
  zip: 'FileArchive',
  tar: 'FileArchive',
  gz: 'FileArchive',
  tgz: 'FileArchive',
  '7z': 'FileArchive',
  rar: 'FileArchive',
  xz: 'FileArchive',
  bz2: 'FileArchive',
  xls: 'FileSpreadsheet',
  xlsx: 'FileSpreadsheet',
  csv: 'FileSpreadsheet',
  pdf: 'FileText',
  txt: 'FileText',
  log: 'FileText',
  md: 'FileText',
  xml: 'FileText',
  yaml: 'FileText',
  yml: 'FileText',
  ini: 'FileText',
  conf: 'FileText',
  cfg: 'FileText',
  htm: 'FileText',
  html: 'FileText',
  js: 'FileText',
  ts: 'FileText',
  css: 'FileText',
  py: 'FileText',
  sh: 'FileText',
};

export const DEFAULT_FILE_ICON: FileTypeIcon = 'File';

export const UPLOAD_TASK_STATUS_LABEL: Record<UploadTaskStatus, string> = {
  uploading: '上传中',
  success: '上传成功',
  error: '上传失败',
};

export const UPLOAD_ERROR_MESSAGE: Record<number, string> = {
  429: '上传过于频繁，请稍后再试',
  403: '没有权限上传文件',
  401: '登录已失效，请重新登录',
};
