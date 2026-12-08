/**
 * 机器端：每小时定时任务里的「每天一次过期共享目录清理」（B-09）+
 * 管理端 manager/app.ts 不再有共享目录定时任务（grep 断言，验收第 7 条）。
 *
 * app.ts 的重依赖全部 mock；间隔参数可以传小，直接驱动 runFileCleanupTick 验证触发节奏。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const mockFileService = vi.hoisted(() => ({
  cleanupExpiredFiles: vi.fn(async () => 0),
  cleanupOldScreenshots: vi.fn(async () => 0),
  cleanupOrphanUserData: vi.fn(async () => 0),
}));

const mockBrowserService = vi.hoisted(() => ({
  getActiveUserDataDirs: vi.fn(() => new Set<string>()),
}));

const mockStorageUsage = vi.hoisted(() => ({
  cleanupExpiredSharedDirs: vi.fn(async () => ({ freedSpace: 0, deletedCount: 0 })),
}));

vi.mock('../../../machine/services/file.service.js', () => ({ fileService: mockFileService }));
vi.mock('../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));
vi.mock('../../../machine/services/storage-usage.service.js', () => mockStorageUsage);

vi.mock('../../../machine/config.js', () => ({
  CONFIG: { dataDir: '/data/playwright', tempDir: '/data/playwright/temp' },
  machineEnv: {},
  loadConfig: vi.fn(() => ({ dataDir: '/data/playwright', tempDir: '/data/playwright/temp' })),
  default: { dataDir: '/data/playwright', tempDir: '/data/playwright/temp' },
}));

vi.mock('../../../machine/browser-utils.js', () => ({
  getUserDataRoot: () => '/data/playwright/user-data',
}));

vi.mock('../../../machine/proxy.service.js', () => ({
  ProxyService: class {
    start() {}
    async stop() {}
  },
}));

vi.mock('../../../machine/grpc/index.js', () => ({
  startGrpcServer: vi.fn(),
  GrpcClient: class {
    on() {}
  },
  setGrpcServerConfig: vi.fn(),
}));

vi.mock('../../../machine/health.service.js', () => ({
  startHealthServer: vi.fn(),
  stopHealthServer: vi.fn(),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('async-retry', () => ({ default: vi.fn() }));

import { runFileCleanupTick, SHARED_CLEANUP_EVERY_N_TICKS, type FileCleanupDeps } from '../../../machine/app.js';

function makeDeps(): FileCleanupDeps {
  return {
    cleanupExpiredFiles: mockFileService.cleanupExpiredFiles,
    cleanupOldScreenshots: mockFileService.cleanupOldScreenshots,
    getActiveUserDataDirs: mockBrowserService.getActiveUserDataDirs,
    cleanupOrphanUserData: (dirs: Set<string>) => mockFileService.cleanupOrphanUserData(dirs),
    cleanupExpiredSharedDirs: (dirs: Set<string>) => mockStorageUsage.cleanupExpiredSharedDirs(dirs),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('机器端每天一次的过期共享目录清理', () => {
  it('每小时 tick 满 24 次（默认）才触发一次：tick 1~23 不触发，tick 24 触发，tick 25 不触发', async () => {
    const deps = makeDeps();

    for (let tick = 1; tick < SHARED_CLEANUP_EVERY_N_TICKS; tick++) {
      await runFileCleanupTick(tick, deps);
    }
    expect(mockStorageUsage.cleanupExpiredSharedDirs).not.toHaveBeenCalled();

    await runFileCleanupTick(SHARED_CLEANUP_EVERY_N_TICKS, deps);
    expect(mockStorageUsage.cleanupExpiredSharedDirs).toHaveBeenCalledTimes(1);

    await runFileCleanupTick(SHARED_CLEANUP_EVERY_N_TICKS + 1, deps);
    expect(mockStorageCleanupCalls()).toBe(1);
  });

  it('间隔参数可以传小：everyNTicks=1 时每次 tick 都触发（单测验证用）', async () => {
    const deps = makeDeps();

    await runFileCleanupTick(1, deps, 1);
    await runFileCleanupTick(2, deps, 1);

    expect(mockStorageUsage.cleanupExpiredSharedDirs).toHaveBeenCalledTimes(2);
    // 活跃目录集合透传给过期清理（正在用的目录不删）
    expect(mockStorageUsage.cleanupExpiredSharedDirs).toHaveBeenCalledWith(new Set<string>());
  });

  it('三个原有清理不受影响，且单个清理失败不影响过期共享目录清理', async () => {
    mockFileService.cleanupExpiredFiles.mockRejectedValueOnce(new Error('boom'));
    const deps = makeDeps();

    await runFileCleanupTick(SHARED_CLEANUP_EVERY_N_TICKS, deps);

    expect(mockFileService.cleanupExpiredFiles).toHaveBeenCalled();
    expect(mockFileService.cleanupOldScreenshots).toHaveBeenCalled();
    expect(mockFileService.cleanupOrphanUserData).toHaveBeenCalled();
    expect(mockStorageUsage.cleanupExpiredSharedDirs).toHaveBeenCalledTimes(1);
  });

  it('清理结果有删除时打日志', async () => {
    mockStorageUsage.cleanupExpiredSharedDirs.mockResolvedValueOnce({ freedSpace: 1234, deletedCount: 2 });
    const { logger } = await import('@shared/utils/logger.js');
    const deps = makeDeps();

    await runFileCleanupTick(SHARED_CLEANUP_EVERY_N_TICKS, deps);

    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('2 个过期共享目录'));
  });
});

/** 帮助函数：让上面的计数断言类型友好 */
function mockStorageCleanupCalls(): number {
  return mockStorageUsage.cleanupExpiredSharedDirs.mock.calls.length;
}

describe('管理端不再有共享目录定时任务（验收第 7 条 grep 断言）', () => {
  const managerApp = readFileSync(join(process.cwd(), 'src', 'manager', 'app.ts'), 'utf-8');
  const machineApp = readFileSync(join(process.cwd(), 'src', 'machine', 'app.ts'), 'utf-8');

  it('src/manager/app.ts 里没有共享目录定时任务', () => {
    expect(managerApp).not.toContain('cleanupOldSharedData');
    expect(managerApp).not.toContain('sharedCleanupInterval');
    expect(managerApp).not.toContain('定时清理共享');
  });

  it('src/machine/app.ts 里挂着每天一次的过期共享目录清理', () => {
    expect(machineApp).toContain('cleanupExpiredSharedDirs');
    expect(machineApp).toContain('SHARED_CLEANUP_EVERY_N_TICKS');
  });
});
