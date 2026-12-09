/**
 * AdminStorageService 单元测试（B-09 后）
 *
 * 统计与清理都通过 admin-storage-cluster.service 向在线机器下发并汇总：
 * - Mock: UserModel, OperationLogModel, admin-storage-cluster.service, StorageService（本机目录大小）, logger
 * - 真实执行: getStorageStats / cleanupUserData / cleanupAllOldData / getSystemStorageStats 的编排逻辑
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const {
  mockFindUserById,
  mockFindAllUsers,
  mockCreateOpLog,
  mockCollectStats,
  mockCleanupCluster,
  mockGetDirectorySize,
} = vi.hoisted(() => ({
  mockFindUserById: vi.fn(),
  mockFindAllUsers: vi.fn(),
  mockCreateOpLog: vi.fn(),
  mockCollectStats: vi.fn(),
  mockCleanupCluster: vi.fn(),
  mockGetDirectorySize: vi.fn(),
}));

vi.mock('../../../models/user.model.js', () => ({
  UserModel: {
    findById: mockFindUserById,
    findAll: mockFindAllUsers,
  },
}));

vi.mock('../../../models/operation-log.model.js', () => ({
  OperationLogModel: {
    create: mockCreateOpLog,
  },
}));

vi.mock('../../../services/admin-storage-cluster.service.js', () => ({
  collectClusterStorageStats: mockCollectStats,
  cleanupClusterUserData: mockCleanupCluster,
}));

vi.mock('../../../services/storage.service.js', () => ({
  StorageService: {
    getDirectorySize: mockGetDirectorySize,
  },
}));

vi.mock('../../../config/storage.config.js', () => ({
  STORAGE_CONFIG: {
    MAX_TOTAL_SIZE_PER_USER: 5 * 1024 * 1024 * 1024,
    SHARED_CLEANUP_AGE_DAYS: 30,
  },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import type * as AdminStorage from '../../../services/admin-storage.service.js';

describe('AdminStorageService（B-09 机器端汇总）', () => {
  let getStorageStats: typeof AdminStorage.getStorageStats;
  let cleanupUserData: typeof AdminStorage.cleanupUserData;
  let cleanupAllOldData: typeof AdminStorage.cleanupAllOldData;
  let getSystemStorageStats: typeof AdminStorage.getSystemStorageStats;

  /** 集群统计的假返回：machine-1 在线（用户 7 有数据），machine-2 不在线 */
  const fakeCluster = () => ({
    users: new Map([
      [
        7,
        {
          userId: 7,
          sessionsSize: 1024,
          sharedSize: 2048,
          totalSize: 3072,
          sessionsCount: 2,
          sharedLastModifiedMs: 1_700_000_000_000,
          machines: [
            {
              machineId: 'machine-1',
              machineName: 'machine-one',
              sessionsSize: 1024,
              sharedSize: 2048,
              sessionsCount: 2,
              sharedLastModifiedMs: 1_700_000_000_000,
            },
          ],
        },
      ],
    ]),
    totalUserDataSize: 3072,
    totalUsers: 1,
    offlineMachines: [{ machineId: 'machine-2', machineName: 'machine-two' }],
    failedMachines: [],
    respondedMachines: 1,
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mockCollectStats.mockResolvedValue(fakeCluster());
    mockGetDirectorySize.mockResolvedValue(0);
    mockFindUserById.mockResolvedValue({ id: 7, username: 'testuser' });

    const mod = await import('../../../services/admin-storage.service.js');
    getStorageStats = mod.getStorageStats;
    cleanupUserData = mod.cleanupUserData;
    cleanupAllOldData = mod.cleanupAllOldData;
    getSystemStorageStats = mod.getSystemStorageStats;
  });

  // ========================================
  // getStorageStats
  // ========================================
  it('按 userId 查询：机器端汇总 + machines[] + sharedLastModified + offlineMachines', async () => {
    const result = await getStorageStats({ userId: 7 });

    expect(mockCollectStats).toHaveBeenCalledTimes(1);
    expect(result.users).toHaveLength(1);
    expect(result.users[0]).toEqual({
      userId: 7,
      username: 'testuser',
      sessionsSize: 1024,
      sharedSize: 2048,
      totalSize: 3072,
      sessionsCount: 2,
      isOverLimit: false,
      machines: [{ machineId: 'machine-1', machineName: 'machine-one', sessionsSize: 1024, sharedSize: 2048 }],
      sharedLastModified: 1_700_000_000_000,
    });
    expect(result.total).toBe(1);
    expect(result.page).toBe(1);
    expect(result.limit).toBe(1);
    expect(result.offlineMachines).toBe(1);
  });

  it('按 userId 查询时用户不存在应该抛出错误', async () => {
    mockFindUserById.mockResolvedValue(null);

    await expect(getStorageStats({ userId: 999 })).rejects.toThrow('用户不存在');
  });

  it('全量查询：数据库用户与机器端统计合并、按合计排序、超限口径不变', async () => {
    const cluster = fakeCluster();
    // 用户 8：数据量大（超限标红）
    cluster.users.set(8, {
      userId: 8,
      sessionsSize: 0,
      sharedSize: 10 * 1024 * 1024 * 1024,
      totalSize: 10 * 1024 * 1024 * 1024,
      sessionsCount: 0,
      sharedLastModifiedMs: 0,
      machines: [
        {
          machineId: 'machine-1',
          machineName: 'machine-one',
          sessionsSize: 0,
          sharedSize: 10 * 1024 * 1024 * 1024,
          sessionsCount: 0,
          sharedLastModifiedMs: 0,
        },
      ],
    });
    mockCollectStats.mockResolvedValue(cluster);
    mockFindAllUsers.mockResolvedValue({
      items: [
        { id: 7, username: 'alice' },
        { id: 8, username: 'bob' },
        { id: 9, username: 'carol' },
      ],
      total: 3,
      page: 1,
      limit: 10000,
      totalPages: 1,
    });

    const result = await getStorageStats({ page: 1, limit: 20, sortBy: 'totalSize', sortOrder: 'desc' });

    expect(result.total).toBe(3);
    expect(result.offlineMachines).toBe(1);
    // 排序：bob(10GB) > alice(3KB) > carol(0)
    expect(result.users.map((user) => user.username)).toEqual(['bob', 'alice', 'carol']);
    // 机器上没有数据的用户：全 0（旧客户端语义不变），没有 machines 字段
    const carol = result.users[2];
    expect(carol.totalSize).toBe(0);
    expect(carol.isOverLimit).toBe(false);
    expect(carol.machines).toBeUndefined();
    expect(carol.sharedLastModified).toBeNull();
    // 超限口径不变：合计 > MAX_TOTAL_SIZE_PER_USER 标红（不拦任何操作）
    expect(result.users[0].isOverLimit).toBe(true);
  });

  it('全量查询的分页生效', async () => {
    mockFindAllUsers.mockResolvedValue({
      items: [
        { id: 7, username: 'alice' },
        { id: 8, username: 'bob' },
        { id: 9, username: 'carol' },
      ],
      total: 3,
      page: 1,
      limit: 10000,
      totalPages: 1,
    });

    const result = await getStorageStats({ page: 2, limit: 2, sortBy: 'username', sortOrder: 'asc' });

    expect(result.total).toBe(3);
    expect(result.page).toBe(2);
    expect(result.users.map((user) => user.username)).toEqual(['carol']);
  });

  // ========================================
  // cleanupUserData
  // ========================================
  it('清理：按用户汇总释放空间、cleanedUsers 只算删到东西的、activeSkipped / skippedMachines 回传', async () => {
    mockCleanupCluster.mockResolvedValue({
      freedSpace: 4096,
      deletedCount: 2,
      machineResults: [
        {
          machineId: 'machine-1',
          machineName: 'machine-one',
          freedSpace: 4096,
          deletedCount: 2,
          skippedUserIds: [8],
          userDetails: [{ userId: 7, freedSpace: 4096, deleted: true }],
        },
      ],
      activeSkippedUserIds: [8],
      skippedMachines: [{ machineId: 'machine-2', machineName: 'machine-two' }],
    });
    mockFindUserById.mockImplementation(async (id: number) =>
      id === 7 ? { id: 7, username: 'alice' } : { id: 8, username: 'bob' }
    );

    const result = await cleanupUserData([7, 8], 'sessions', 1);

    expect(mockCleanupCluster).toHaveBeenCalledWith({ userIds: [7, 8], type: 'sessions' });
    expect(result.freedSpace).toBe(4096);
    expect(result.cleanedUsers).toBe(1);
    expect(result.details).toEqual([{ userId: 7, username: 'alice', freedSpace: 4096 }]);
    expect(result.skippedMachines).toEqual([{ machineId: 'machine-2', machineName: 'machine-two' }]);
    expect(result.activeSkipped).toEqual([{ userId: 8, username: 'bob' }]);
    // 操作日志照记
    expect(mockCreateOpLog).toHaveBeenCalledWith(expect.objectContaining({ admin_id: 1, action: '清理用户存储' }));
  });

  it('清理什么都没删到时响应不带 skippedMachines / activeSkipped 字段（旧客户端语义不变）', async () => {
    mockCleanupCluster.mockResolvedValue({
      freedSpace: 0,
      deletedCount: 0,
      machineResults: [
        {
          machineId: 'machine-1',
          machineName: 'machine-one',
          freedSpace: 0,
          deletedCount: 0,
          skippedUserIds: [],
          userDetails: [],
        },
      ],
      activeSkippedUserIds: [],
      skippedMachines: [],
    });

    const result = await cleanupUserData([7], 'sessions', 1);

    expect(result.cleanedUsers).toBe(0);
    expect(result.details).toEqual([]);
    expect(result).not.toHaveProperty('skippedMachines');
    expect(result).not.toHaveProperty('activeSkipped');
  });

  it('操作日志记录失败时应该 warn 但不抛错', async () => {
    mockCleanupCluster.mockResolvedValue({
      freedSpace: 512,
      deletedCount: 1,
      machineResults: [
        {
          machineId: 'machine-1',
          machineName: 'machine-one',
          freedSpace: 512,
          deletedCount: 1,
          skippedUserIds: [],
          userDetails: [{ userId: 7, freedSpace: 512, deleted: true }],
        },
      ],
      activeSkippedUserIds: [],
      skippedMachines: [],
    });
    mockCreateOpLog.mockRejectedValue(new Error('DB error'));

    const result = await cleanupUserData([7], 'sessions', 1);

    expect(result.cleanedUsers).toBe(1);
    expect(result.freedSpace).toBe(512);
  });

  // ========================================
  // cleanupAllOldData
  // ========================================
  it('days 缺省时用 SHARED_CLEANUP_AGE_DAYS；响应带 skippedMachines', async () => {
    mockCleanupCluster.mockResolvedValue({
      freedSpace: 2048,
      deletedCount: 1,
      machineResults: [
        {
          machineId: 'machine-1',
          machineName: 'machine-one',
          freedSpace: 2048,
          deletedCount: 1,
          skippedUserIds: [],
          userDetails: [],
        },
      ],
      activeSkippedUserIds: [],
      skippedMachines: [{ machineId: 'machine-2', machineName: 'machine-two' }],
    });

    const result = await cleanupAllOldData(undefined, 1);

    expect(mockCleanupCluster).toHaveBeenCalledWith({ type: 'shared', olderThanDays: 30 });
    expect(result).toEqual({
      deletedCount: 1,
      freedSpace: 2048,
      skippedMachines: [{ machineId: 'machine-2', machineName: 'machine-two' }],
    });
    expect(mockCreateOpLog).toHaveBeenCalledWith(
      expect.objectContaining({ admin_id: 1, action: '清理旧数据', details: expect.objectContaining({ days: 30 }) })
    );
  });

  it('传了 days 时按传入值下发；日志失败不抛错', async () => {
    mockCleanupCluster.mockResolvedValue({
      freedSpace: 0,
      deletedCount: 0,
      machineResults: [],
      activeSkippedUserIds: [],
      skippedMachines: [],
    });
    mockCreateOpLog.mockRejectedValue(new Error('DB error'));

    const result = await cleanupAllOldData(7, 2);

    expect(mockCleanupCluster).toHaveBeenCalledWith({ type: 'shared', olderThanDays: 7 });
    expect(result).toEqual({ deletedCount: 0, freedSpace: 0 });
  });

  // ========================================
  // getSystemStorageStats
  // ========================================
  it('本机目录（uploads/screenshots/temp）+ 机器端用户数据汇总 + offlineMachines', async () => {
    mockGetDirectorySize.mockImplementation(async (dir: string) => {
      if (dir.includes('uploads')) return 100;
      if (dir.includes('screenshots')) return 200;
      if (dir.includes('temp')) return 300;
      return 0;
    });

    const result = await getSystemStorageStats();

    expect(result).toEqual({
      totalUsers: 1,
      totalStorageSize: 100 + 200 + 300 + 3072,
      uploadsSize: 100,
      screenshotsSize: 200,
      tempSize: 300,
      userStorageSize: 3072,
      offlineMachines: 1,
    });
    // 管理端不再读自己盘上的 data/user-data
    expect(mockGetDirectorySize).not.toHaveBeenCalledWith(expect.stringContaining('user-data'));
  });

  it('所有机器都在线时不带 offlineMachines 字段', async () => {
    const cluster = fakeCluster();
    cluster.offlineMachines = [];
    mockCollectStats.mockResolvedValue(cluster);

    const result = await getSystemStorageStats();

    expect(result).not.toHaveProperty('offlineMachines');
  });

  // ========================================
  // failedMachines（在线但这次没统计到的机器数）
  // ========================================
  it('一台在线机器没统计到（旧版机器端 UNIMPLEMENTED / 超时）：两个接口都带 failedMachines: 1，offlineMachines 不变', async () => {
    const cluster = fakeCluster();
    cluster.failedMachines = [
      { machineId: 'machine-3', machineName: 'machine-three', error: 'Method ReportUserStorageUsage unimplemented' },
    ];
    mockCollectStats.mockResolvedValue(cluster);

    const stats = await getStorageStats({ userId: 7 });
    expect(stats.offlineMachines).toBe(1);
    // 旧代码上红的就是这条：旧实现把 cluster.failedMachines 丢掉了
    expect(stats.failedMachines).toBe(1);

    const system = await getSystemStorageStats();
    expect(system.offlineMachines).toBe(1);
    expect(system.failedMachines).toBe(1);
  });

  it('多台失败取台数；没有统计失败的机器时两个接口都不带 failedMachines 字段', async () => {
    const cluster = fakeCluster();
    cluster.failedMachines = [
      { machineId: 'machine-3', machineName: 'machine-three', error: 'deadline exceeded' },
      { machineId: 'machine-4', machineName: 'machine-four', error: 'unavailable' },
    ];
    mockCollectStats.mockResolvedValue(cluster);

    expect((await getStorageStats({ userId: 7 })).failedMachines).toBe(2);
    expect((await getSystemStorageStats()).failedMachines).toBe(2);

    mockCollectStats.mockResolvedValue(fakeCluster());
    expect(await getStorageStats({ userId: 7 })).not.toHaveProperty('failedMachines');
    expect(await getSystemStorageStats()).not.toHaveProperty('failedMachines');
  });
});
