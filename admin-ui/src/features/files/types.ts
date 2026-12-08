export type FileListItem = {
  filename: string;
  url: string;
  size: number;
  uploadedAt: string;
};

export type UploadResult = {
  filename: string;
  savedFilename: string;
  url: string;
  mimetype: string;
  size: number;
};

export type UploadTaskStatus = 'uploading' | 'success' | 'error';

export type UploadTask = {
  fileName: string;
  fileSize: number;
  status: UploadTaskStatus;
  loaded: number;
  progress: number;
  result?: { url: string; size: number };
  errorMessage?: string;
  canRetry?: boolean;
};
