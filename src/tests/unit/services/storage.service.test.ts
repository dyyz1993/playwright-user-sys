/**
 * StorageService 单元测试（B-09 后的精简版）
 *
 * B-09 起统计与清理都落在机器端（admin-storage-cluster.service + machine/services/storage-usage.service），
 * 管理端不再读自己盘上的 data/user-data：这里只剩格式化、目录大小计算（管理端自己的 uploads / screenshots /
 * temp 目录还在用）和配额判定纯函数。
 *
 * Mock 策略:
 * - Mock: fs/promises, fs, STORAGE_CONFIG, logger
 * - 真实执行: formatBytes / getDirectorySize / checkUserStorageLimit 的业务逻辑
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('fs/promises', () => ({
  readdir: vi.fn(),
  stat: vi.fn(),
  rm: vi.fn(),
}));

vi.mock('fs', () => ({
  existsSync: vi.fn().mockReturnValue(false),
}));

vi.mock('../../../config/storage.config.js', () => ({
  STORAGE_CONFIG: {
    MAX_SESSION_SIZE: 500 * 1024 * 1024,
    MAX_SHARED_SIZE_PER_USER: 2 * 1024 * 1024 * 1024,
    MAX_TOTAL_SIZE_PER_USER: 5 * 1024 * 1024 * 1024,
  },
}));

vi.mock('../../../shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

describe('StorageService', () => {
  let StorageService: typeof import('../../../services/storage.service.js').StorageService;

  beforeEach(async () => {
    vi.clearAllMocks();

    const module = await import('../../../services/storage.service.js');
    StorageService = module.StorageService;
  });

  // ========================================
  // formatBytes
  // ========================================
  it('应该正确格式化字节为人类可读格式', () => {
    expect(StorageService.formatBytes(0)).toBe('0 Bytes');
    expect(StorageService.formatBytes(1024)).toBe('1 KB');
    expect(StorageService.formatBytes(1024 * 1024)).toBe('1 MB');
    expect(StorageService.formatBytes(1024 * 1024 * 1024)).toBe('1 GB');
  });

  it('应该支持自定义小数位', () => {
    expect(StorageService.formatBytes(1536, 0)).toBe('2 KB');
    expect(StorageService.formatBytes(1536, 2)).toBe('1.5 KB');
  });

  it('负数小数位应该被当作 0 处理', () => {
    expect(StorageService.formatBytes(1536, -1)).toBe('2 KB');
  });

  // ========================================
  // getDirectorySize（管理端自己的 uploads / screenshots / temp 目录还在用）
  // ========================================
  it('目录不存在时应该返回 0', async () => {
    const { existsSync } = await import('fs');
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await StorageService.getDirectorySize('/nonexistent');

    expect(result).toBe(0);
  });

  it('空目录应该返回 0', async () => {
    const { existsSync } = await import('fs');
    const { readdir } = await import('fs/promises');

    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readdir).mockResolvedValue([] as never);

    const result = await StorageService.getDirectorySize('/empty');

    expect(result).toBe(0);
  });

  it('包含文件的目录应该返回文件大小总和', async () => {
    const { existsSync } = await import('fs');
    const { readdir, stat } = await import('fs/promises');

    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readdir).mockResolvedValue([
      { name: 'a.txt', isDirectory: () => false, isFile: () => true },
      { name: 'b.txt', isDirectory: () => false, isFile: () => true },
    ] as never);
    vi.mocked(stat)
      .mockResolvedValueOnce({ size: 100 } as never)
      .mockResolvedValueOnce({ size: 200 } as never);

    const result = await StorageService.getDirectorySize('/files');

    expect(result).toBe(300);
  });

  it('stat 文件失败时应该跳过该文件', async () => {
    const { existsSync } = await import('fs');
    const { readdir, stat } = await import('fs/promises');

    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readdir).mockResolvedValue([
      { name: 'a.txt', isDirectory: () => false, isFile: () => true },
      { name: 'b.txt', isDirectory: () => false, isFile: () => true },
    ] as never);
    vi.mocked(stat)
      .mockRejectedValueOnce(new Error('permission denied'))
      .mockResolvedValueOnce({ size: 200 } as never);

    const result = await StorageService.getDirectorySize('/files');

    expect(result).toBe(200);
  });

  // ========================================
  // checkUserStorageLimit（纯函数：统计由调用方传入，不再读本地磁盘）
  // ========================================
  it('未超限时应该允许创建', () => {
    const result = StorageService.checkUserStorageLimit({ sessionsSize: 0, sharedSize: 0, totalSize: 0 });

    expect(result.canCreateSession).toBe(true);
    expect(result.canCreateShared).toBe(true);
    expect(result.reason).toBeUndefined();
  });

  it('总量超限时应该禁止所有操作', () => {
    const result = StorageService.checkUserStorageLimit({
      sessionsSize: 6 * 1024 * 1024 * 1024,
      sharedSize: 0,
      totalSize: 6 * 1024 * 1024 * 1024,
    });

    expect(result.canCreateSession).toBe(false);
    expect(result.canCreateShared).toBe(false);
    expect(result.reason).toContain('Total storage limit exceeded');
  });

  it('共享目录超过共享上限时应该拒绝共享', () => {
    const result = StorageService.checkUserStorageLimit({
      sessionsSize: 0,
      sharedSize: 3 * 1024 * 1024 * 1024,
      totalSize: 3 * 1024 * 1024 * 1024,
    });

    expect(result.canCreateSession).toBe(true);
    expect(result.canCreateShared).toBe(false);
    expect(result.reason).toContain('Shared storage limit exceeded');
  });

  it('会话大小超过单个限制时应该禁止', () => {
    const result = StorageService.checkUserStorageLimit(
      { sessionsSize: 0, sharedSize: 0, totalSize: 0 },
      600 * 1024 * 1024
    );

    expect(result.canCreateSession).toBe(false);
    expect(result.reason).toContain('Session size exceeds maximum limit');
  });
});
