import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../config/storage.config.js', () => ({
  STORAGE_CONFIG: {
    MAX_SESSION_SIZE: 500 * 1024 * 1024,
    MAX_SHARED_SIZE_PER_USER: 2 * 1024 * 1024 * 1024,
    MAX_TOTAL_SIZE_PER_USER: 5 * 1024 * 1024 * 1024,
  },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;
const MAX_TOTAL = 5 * GB;

describe('Storage Quota - 配额用尽场景（B-09 后 checkUserStorageLimit 是纯函数，统计由调用方传入）', () => {
  let StorageService: typeof import('../../../services/storage.service.js').StorageService;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import('../../../services/storage.service.js');
    StorageService = mod.StorageService;
  });

  function stats(sessionsSize: number, sharedSize: number) {
    return { sessionsSize, sharedSize, totalSize: sessionsSize + sharedSize };
  }

  it('SQ-01: 用户存储未超限时应该允许创建会话', () => {
    const result = StorageService.checkUserStorageLimit(stats(0, 0), 100 * MB);

    expect(result.canCreateSession).toBe(true);
    expect(result.canCreateShared).toBe(true);
    expect(result.reason).toBeUndefined();
  });

  it('SQ-02: 用户存储已达上限时应该拒绝所有操作', () => {
    const result = StorageService.checkUserStorageLimit(stats(5 * GB, 0), 1 * MB);

    expect(result.canCreateSession).toBe(false);
    expect(result.canCreateShared).toBe(false);
    expect(result.reason).toContain('Total storage limit exceeded');
  });

  it('SQ-03: 已用空间 + 新文件恰好等于配额时应该允许', () => {
    const result = StorageService.checkUserStorageLimit(stats(MAX_TOTAL - 100 * MB, 0), 100 * MB);

    expect(result.canCreateSession).toBe(true);
    expect(result.reason).toBeUndefined();
  });

  it('SQ-04: 已用空间 + 新文件超过配额时应该拒绝', () => {
    const result = StorageService.checkUserStorageLimit(stats(MAX_TOTAL - 50 * MB, 0), 100 * MB);

    expect(result.canCreateSession).toBe(false);
    expect(result.reason).toContain('Total storage limit exceeded');
  });

  it('SQ-05: 配额为 0 时任何上传都应该被拒绝', async () => {
    const { STORAGE_CONFIG } = await import('../../../config/storage.config.js');
    (STORAGE_CONFIG as unknown as Record<string, unknown>).MAX_TOTAL_SIZE_PER_USER = 0;

    const result = StorageService.checkUserStorageLimit(stats(0, 0), 1);

    expect(result.canCreateSession).toBe(false);
    expect(result.canCreateShared).toBe(false);

    (STORAGE_CONFIG as unknown as Record<string, unknown>).MAX_TOTAL_SIZE_PER_USER = MAX_TOTAL;
  });

  it('SQ-06: 已用空间恰好等于配额但无新增时仍允许', () => {
    const result = StorageService.checkUserStorageLimit(stats(MAX_TOTAL, 0), 0);

    expect(result.canCreateSession).toBe(true);
    expect(result.canCreateShared).toBe(true);
    expect(result.reason).toBeUndefined();
  });

  it('SQ-07: 超出配额 1 字节也应该被拒绝', () => {
    const result = StorageService.checkUserStorageLimit(stats(MAX_TOTAL + 1, 0), 0);

    expect(result.canCreateSession).toBe(false);
    expect(result.canCreateShared).toBe(false);
    expect(result.reason).toContain('Total storage limit exceeded');
  });

  it('SQ-08: 单个会话超过 500MB 限制应该被拒绝', () => {
    const result = StorageService.checkUserStorageLimit(stats(0, 0), 501 * MB);

    expect(result.canCreateSession).toBe(false);
    expect(result.reason).toContain('Session size exceeds maximum limit');
  });

  it('SQ-09: 共享空间超限时应该禁止创建共享但允许会话', () => {
    const result = StorageService.checkUserStorageLimit(stats(0, 3 * GB), 0);

    expect(result.canCreateSession).toBe(true);
    expect(result.canCreateShared).toBe(false);
    expect(result.reason).toContain('Shared storage limit exceeded');
  });

  it('SQ-10: 拒绝时应该返回准确的当前存储统计', () => {
    const result = StorageService.checkUserStorageLimit(stats(4 * GB, 2 * GB), 2 * GB);

    expect(result.stats).toBeDefined();
    expect(result.stats!.sessionsSize).toBe(4 * GB);
    expect(result.stats!.sharedSize).toBe(2 * GB);
    expect(result.stats!.totalSize).toBe(6 * GB);
  });

  it('SQ-11: 相同输入的多次配额检查结果应该一致', () => {
    const result1 = StorageService.checkUserStorageLimit(stats(3 * GB, 1 * GB), 100 * MB);
    const result2 = StorageService.checkUserStorageLimit(stats(3 * GB, 1 * GB), 100 * MB);

    expect(result1.canCreateSession).toBe(result2.canCreateSession);
    expect(result1.canCreateShared).toBe(result2.canCreateShared);
    expect(result1.reason).toBe(result2.reason);
  });
});
