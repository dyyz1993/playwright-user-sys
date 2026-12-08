import * as lucideIcons from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/api/errors';
import { DEFAULT_FILE_ICON, FILE_ICON_BY_EXTENSION, IMAGE_EXTENSIONS, THUMBNAIL_MAX_BYTES } from '../constants';
import type { FileListItem } from '../types';
import {
  getFileExtension,
  getFileThumbnail,
  getPreviewImages,
  isFileTooLarge,
  isSafeUploadUrl,
  sortFilesByUploadedAt,
  toUploadErrorMessage,
} from '../utils';

function makeFile(overrides: Partial<FileListItem> = {}): FileListItem {
  return {
    filename: 'demo.png',
    url: '/uploads/1733599200123-demo.png',
    size: 1024,
    uploadedAt: '2026-12-07T02:00:00.000Z',
    ...overrides,
  };
}

describe('files constants', () => {
  it('defines expected thumbnail limit and image extensions', () => {
    expect(THUMBNAIL_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(IMAGE_EXTENSIONS).toEqual(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico']);
    expect(DEFAULT_FILE_ICON).toBe('File');
  });

  it('maps extensions to valid lucide-react icon exports', () => {
    expect(FILE_ICON_BY_EXTENSION.json).toBe('FileJson');
    expect(FILE_ICON_BY_EXTENSION.zip).toBe('FileArchive');
    expect(FILE_ICON_BY_EXTENSION.xlsx).toBe('FileSpreadsheet');
    expect(FILE_ICON_BY_EXTENSION.pdf).toBe('FileText');
    const iconNames = new Set([...Object.values(FILE_ICON_BY_EXTENSION), DEFAULT_FILE_ICON]);
    for (const name of iconNames) {
      expect(lucideIcons).toHaveProperty(name);
    }
  });
});

describe('sortFilesByUploadedAt', () => {
  it('sorts newest first without mutating input and preserves order on equal timestamps', () => {
    const a = makeFile({ filename: 'a.txt', url: '/uploads/a.txt', uploadedAt: '2026-12-06T10:00:00.000Z' });
    const b = makeFile({ filename: 'b.txt', url: '/uploads/b.txt', uploadedAt: '2026-12-07T02:00:00.000Z' });
    const c = makeFile({ filename: 'c.txt', url: '/uploads/c.txt', uploadedAt: '2026-12-07T02:00:00.000Z' });
    const list = [a, b, c];
    const sorted = sortFilesByUploadedAt(list);
    expect(sorted.map((item) => item.filename)).toEqual(['b.txt', 'c.txt', 'a.txt']);
    expect(list.map((item) => item.filename)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(sortFilesByUploadedAt([])).toEqual([]);
  });
});

describe('isFileTooLarge', () => {
  it('handles equal, over, and unknown limits', () => {
    expect(isFileTooLarge(1024, 1024)).toBe(false);
    expect(isFileTooLarge(1025, 1024)).toBe(true);
    expect(isFileTooLarge(10_000_000, null)).toBe(false);
    expect(isFileTooLarge(10_000_000, undefined)).toBe(false);
  });
});

describe('toUploadErrorMessage', () => {
  it('prefers backend error message and appends hint for 400 size limit', () => {
    expect(toUploadErrorMessage(new ApiError(400, '不允许上传 .exe 类型的文件'), 100)).toBe(
      '不允许上传 .exe 类型的文件'
    );
    expect(toUploadErrorMessage(new ApiError(400, '文件大小超过限制 (100MB)'), 100)).toBe(
      '文件大小超过限制 (100MB)，请压缩后再上传'
    );
  });

  it('returns status-based fallback messages and null on abort', () => {
    expect(toUploadErrorMessage(new ApiError(413, ''), 1024)).toBe('文件大小超过限制（1.0 KB），请压缩后再上传');
    expect(toUploadErrorMessage(new ApiError(429, ''), null)).toBe('上传过于频繁，请稍后再试');
    expect(toUploadErrorMessage(new ApiError(403, ''), null)).toBe('没有权限上传文件');
    expect(toUploadErrorMessage(new ApiError(401, ''), null)).toBe('登录已失效，请重新登录');
    expect(toUploadErrorMessage(new ApiError(502, ''), null)).toBe('上传失败（HTTP 502）');
    expect(toUploadErrorMessage(new ApiError(0, '网络连接失败，请检查网络后重试'), null)).toBe(
      '网络连接失败，请检查网络后重试'
    );
    expect(toUploadErrorMessage(new ApiError(0, '上传已取消'), null)).toBeNull();
  });
});

describe('thumbnail helpers', () => {
  it('validates safe upload urls strictly', () => {
    expect(isSafeUploadUrl('/uploads/abc-123.png')).toBe(true);
    expect(isSafeUploadUrl('https://evil.example/a.png')).toBe(false);
    expect(isSafeUploadUrl('//evil.example/b.png')).toBe(false);
    expect(isSafeUploadUrl('/uploads/../secret/c.png')).toBe(false);
    expect(isSafeUploadUrl('/uploads/d.png?x=1')).toBe(false);
    expect(isSafeUploadUrl('/uploads/e/f.png')).toBe(false);
    expect(isSafeUploadUrl('/uploads/g.png#frag')).toBe(false);
    expect(isSafeUploadUrl('/uploads/a\\b.png')).toBe(false);
    expect(isSafeUploadUrl('')).toBe(false);
  });

  it('extracts lowercase extension from url first, falling back to filename', () => {
    expect(getFileExtension('/uploads/1-a.PNG', 'ignored.txt')).toBe('png');
    expect(getFileExtension('/uploads/1-noext', 'fallback.WEBP')).toBe('webp');
    expect(getFileExtension('/uploads/1-j.txt', 'j.png')).toBe('txt');
  });

  it('classifies thumbnails by safety, extension, and 8 MB threshold', () => {
    expect(getFileThumbnail(makeFile({ url: '/uploads/a.png', size: THUMBNAIL_MAX_BYTES }))).toEqual({
      kind: 'image',
      src: '/uploads/a.png',
    });
    expect(getFileThumbnail(makeFile({ url: '/uploads/big.png', size: THUMBNAIL_MAX_BYTES + 1 }))).toEqual({
      kind: 'image-large',
      icon: 'Image',
    });
    expect(getFileThumbnail(makeFile({ url: 'https://evil.example/a.png', filename: 'a.png' }))).toEqual({
      kind: 'icon',
      icon: 'File',
    });
    expect(getFileThumbnail(makeFile({ url: '/uploads/data.json', filename: 'data.json' }))).toEqual({
      kind: 'icon',
      icon: 'FileJson',
    });
    expect(getFileThumbnail(makeFile({ url: '/uploads/unknown.weird', filename: 'unknown.weird' }))).toEqual({
      kind: 'icon',
      icon: 'File',
    });
  });

  it('filters preview images keeping order, large images, and svg', () => {
    const files = [
      makeFile({ filename: 'a.png', url: '/uploads/a.png', size: 100 }),
      makeFile({ filename: 'b.pdf', url: '/uploads/b.pdf', size: 100 }),
      makeFile({ filename: 'c.svg', url: '/uploads/c.svg', size: 100 }),
      makeFile({ filename: 'big.jpg', url: '/uploads/big.jpg', size: THUMBNAIL_MAX_BYTES + 10 }),
      makeFile({ filename: 'evil.png', url: 'https://evil.example/evil.png', size: 100 }),
    ];
    expect(getPreviewImages(files).map((f) => f.filename)).toEqual(['a.png', 'c.svg', 'big.jpg']);
  });
});
