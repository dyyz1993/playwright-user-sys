import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { StorageService } from '../../src/services/storage.service.js';
import { STORAGE_CONFIG } from '../../src/config/storage.config.js';
import { mkdir, writeFile, rm } from 'fs/promises';
import { join } from 'path';

/**
 * B-09 起统计与清理都落在机器端（machine/services/storage-usage.service.ts），
 * 管理端的 StorageService 只保留格式化、目录大小计算（管理端自己的 uploads / screenshots / temp
 * 目录还在用）和配额判定的纯函数（checkUserStorageLimit 无调用方，超限只在存储页标红提示，
 * 不拦创建会话——用户 2026-12-08 拍板维持现状）。
 */
describe('StorageService', () => {
  const testBasePath = join(process.cwd(), 'data', 'storage-service-test');

  beforeEach(async () => {
    await mkdir(testBasePath, { recursive: true });
  });

  afterEach(async () => {
    await rm(testBasePath, { recursive: true, force: true });
  });

  describe('formatBytes', () => {
    it('should format 0 bytes correctly', () => {
      expect(StorageService.formatBytes(0)).toBe('0 Bytes');
    });

    it('should format bytes correctly', () => {
      expect(StorageService.formatBytes(500)).toBe('500 Bytes');
    });

    it('should format kilobytes correctly', () => {
      expect(StorageService.formatBytes(1024)).toBe('1 KB');
      expect(StorageService.formatBytes(1536)).toBe('1.5 KB');
    });

    it('should format megabytes correctly', () => {
      expect(StorageService.formatBytes(1024 * 1024)).toBe('1 MB');
      expect(StorageService.formatBytes(5 * 1024 * 1024)).toBe('5 MB');
    });

    it('should format gigabytes correctly', () => {
      expect(StorageService.formatBytes(1024 * 1024 * 1024)).toBe('1 GB');
      expect(StorageService.formatBytes(2.5 * 1024 * 1024 * 1024)).toBe('2.5 GB');
    });

    it('should respect decimal parameter', () => {
      expect(StorageService.formatBytes(1536, 0)).toBe('2 KB');
      expect(StorageService.formatBytes(1536, 3)).toBe('1.5 KB');
    });
  });

  describe('getDirectorySize', () => {
    it('should return 0 for non-existent directory', async () => {
      const size = await StorageService.getDirectorySize('/non/existent/path');
      expect(size).toBe(0);
    });

    it('should calculate size of empty directory', async () => {
      const size = await StorageService.getDirectorySize(testBasePath);
      expect(size).toBe(0);
    });

    it('should calculate size of directory with files', async () => {
      const file1 = join(testBasePath, 'file1.txt');
      const file2 = join(testBasePath, 'file2.txt');
      await writeFile(file1, 'a'.repeat(1000));
      await writeFile(file2, 'b'.repeat(2000));

      const size = await StorageService.getDirectorySize(testBasePath);
      expect(size).toBe(3000);
    });

    it('should calculate size of nested directories', async () => {
      const nestedDir = join(testBasePath, 'level1', 'level2');
      await mkdir(nestedDir, { recursive: true });

      await writeFile(join(testBasePath, 'file1.txt'), 'a'.repeat(1000));
      await writeFile(join(testBasePath, 'level1', 'file2.txt'), 'b'.repeat(2000));
      await writeFile(join(nestedDir, 'file3.txt'), 'c'.repeat(3000));

      const size = await StorageService.getDirectorySize(testBasePath);
      expect(size).toBe(6000);
    });
  });

  describe('checkUserStorageLimit（纯函数：统计由调用方传入）', () => {
    it('should allow operations when usage is within limits', () => {
      const check = StorageService.checkUserStorageLimit({ sessionsSize: 0, sharedSize: 0, totalSize: 0 });

      expect(check.canCreateSession).toBe(true);
      expect(check.canCreateShared).toBe(true);
      expect(check.reason).toBeUndefined();
      expect(check.stats).toBeDefined();
    });

    it('should include stats in check result', () => {
      const check = StorageService.checkUserStorageLimit({ sessionsSize: 1000, sharedSize: 0, totalSize: 1000 });

      expect(check.stats).toBeDefined();
      expect(check.stats!.sessionsSize).toBe(1000);
    });

    it('should reject when additional session size exceeds maximum', () => {
      const hugeSize = STORAGE_CONFIG.MAX_SESSION_SIZE + 1;
      const check = StorageService.checkUserStorageLimit({ sessionsSize: 0, sharedSize: 0, totalSize: 0 }, hugeSize);

      expect(check.canCreateSession).toBe(false);
      expect(check.reason).toContain('Session size exceeds maximum limit');
    });

    it('should reject when total usage exceeds limit', () => {
      const check = StorageService.checkUserStorageLimit({
        sessionsSize: STORAGE_CONFIG.MAX_TOTAL_SIZE_PER_USER + 1,
        sharedSize: 0,
        totalSize: STORAGE_CONFIG.MAX_TOTAL_SIZE_PER_USER + 1,
      });

      expect(check.canCreateSession).toBe(false);
      expect(check.canCreateShared).toBe(false);
      expect(check.reason).toContain('Total storage limit exceeded');
    });

    it('should allow when projected usage exactly equals the limit', () => {
      const check = StorageService.checkUserStorageLimit(
        {
          sessionsSize: STORAGE_CONFIG.MAX_TOTAL_SIZE_PER_USER - 1000,
          sharedSize: 0,
          totalSize: STORAGE_CONFIG.MAX_TOTAL_SIZE_PER_USER - 1000,
        },
        1000
      );

      expect(check.canCreateSession).toBe(true);
      expect(check.reason).toBeUndefined();
    });
  });
});
