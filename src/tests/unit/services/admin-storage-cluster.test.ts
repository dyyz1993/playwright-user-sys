/**
 * 管理端：存储统计 / 清理的多机下发与汇总（B-09 admin-storage-cluster.service）。
 *
 * connectionManager 与机器查库全部 mock，验证：
 * - 两台在线机器的同名用户相加、machines[]、单机部署走同一条路
 * - 不在线的机器计入 offlineMachines，接口不失败
 * - 机器回 UNIMPLEMENTED / 抛错：统计不计入、清理进 skippedMachines，错误只记日志
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockConnectionManager = vi.hoisted(() => ({
  isConnected: vi.fn(),
  reportUserStorageUsage: vi.fn(),
  cleanupUserData: vi.fn(),
}));

const mockFindAllMachines = vi.hoisted(() => vi.fn());

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: mockConnectionManager,
}));

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: { findAll: mockFindAllMachines },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { collectClusterStorageStats, cleanupClusterUserData } from '../../../services/admin-storage-cluster.service.js';

function machineReport(
  users: Array<{ id: number; sessions: number; shared: number; count: number; lastModified: number }>
) {
  return {
    users: users.map((user) => ({
      user_id: user.id,
      sessions_size: user.sessions,
      shared_size: user.shared,
      sessions_count: user.count,
      shared_last_modified_ms: user.lastModified,
    })),
    totalUserDataSize: users.reduce((sum, user) => sum + user.sessions + user.shared, 0),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindAllMachines.mockResolvedValue({
    items: [
      { id: 'machine-1', hostname: 'machine-one' },
      { id: 'machine-2', hostname: 'machine-two' },
    ],
    total: 2,
    page: 1,
    limit: 10000,
    totalPages: 1,
  });
  mockConnectionManager.isConnected.mockImplementation((machineId: string) => machineId === 'machine-1');
});

describe('collectClusterStorageStats —— 统计汇总（验收第 2 条）', () => {
  it('两台在线机器：同名用户跨机器相加，machines[] 只列有该用户数据的机器且相加 = 这一行', async () => {
    mockConnectionManager.isConnected.mockReturnValue(true);
    mockConnectionManager.reportUserStorageUsage.mockImplementation(async (machineId: string) =>
      machineId === 'machine-1'
        ? machineReport([
            { id: 7, sessions: 100, shared: 200, count: 1, lastModified: 1000 },
            { id: 8, sessions: 0, shared: 0, count: 0, lastModified: 0 },
          ])
        : machineReport([{ id: 7, sessions: 50, shared: 0, count: 2, lastModified: 2000 }])
    );

    const result = await collectClusterStorageStats();

    const user7 = result.users.get(7);
    expect(user7).toBeDefined();
    expect(user7!.sessionsSize).toBe(150);
    expect(user7!.sharedSize).toBe(200);
    expect(user7!.totalSize).toBe(350);
    expect(user7!.sessionsCount).toBe(3);
    expect(user7!.sharedLastModifiedMs).toBe(2000);
    expect(user7!.machines.map((machine) => machine.machineId).sort()).toEqual(['machine-1', 'machine-2']);
    // 各机器相加 = 这一行
    expect(user7!.machines.reduce((sum, machine) => sum + machine.sessionsSize + machine.sharedSize, 0)).toBe(
      user7!.totalSize
    );
    // 只列有该用户数据的机器：用户 8 只在 machine-1 上有记录
    const user8 = result.users.get(8);
    expect(user8!.machines).toHaveLength(1);
    expect(user8!.machines[0].machineId).toBe('machine-1');
    expect(result.totalUsers).toBe(2);
    expect(result.totalUserDataSize).toBe(350);
    expect(result.offlineMachines).toEqual([]);
  });

  it('一台不在线：offlineMachines = 1，统计只来自在线机器，接口不失败', async () => {
    // 默认 beforeEach：machine-1 在线、machine-2 不在线
    mockConnectionManager.reportUserStorageUsage.mockResolvedValue(
      machineReport([{ id: 7, sessions: 100, shared: 0, count: 1, lastModified: 1000 }])
    );

    const result = await collectClusterStorageStats();

    expect(result.offlineMachines).toEqual([{ machineId: 'machine-2', machineName: 'machine-two' }]);
    expect(mockConnectionManager.reportUserStorageUsage).toHaveBeenCalledTimes(1);
    expect(mockConnectionManager.reportUserStorageUsage).toHaveBeenCalledWith('machine-1');
    expect(result.totalUserDataSize).toBe(100);
  });

  it('机器回 UNIMPLEMENTED / 抛错：不计入统计、只记日志、接口不失败（验收第 3 条）', async () => {
    mockConnectionManager.isConnected.mockReturnValue(true);
    const unimplemented = Object.assign(new Error('Method ReportUserStorageUsage unimplemented'), { code: 12 });
    mockConnectionManager.reportUserStorageUsage.mockRejectedValue(unimplemented);

    const result = await collectClusterStorageStats();

    expect(result.users.size).toBe(0);
    expect(result.respondedMachines).toBe(0);
    expect(result.failedMachines).toHaveLength(2);
    expect(result.failedMachines[0].machineId).toBe('machine-1');
  });

  it('单机部署走同一条路', async () => {
    mockFindAllMachines.mockResolvedValue({
      items: [{ id: 'only-1', hostname: 'single' }],
      total: 1,
      page: 1,
      limit: 10000,
      totalPages: 1,
    });
    mockConnectionManager.isConnected.mockReturnValue(true);
    mockConnectionManager.reportUserStorageUsage.mockResolvedValue(
      machineReport([{ id: 7, sessions: 10, shared: 20, count: 1, lastModified: 5 }])
    );

    const result = await collectClusterStorageStats();

    expect(result.totalUsers).toBe(1);
    expect(result.users.get(7)!.machines).toHaveLength(1);
    expect(result.offlineMachines).toEqual([]);
  });
});

describe('cleanupClusterUserData —— 清理汇总（验收第 3 / 5 条）', () => {
  it('各机器的释放空间相加，跳过的用户跨机器去重', async () => {
    mockConnectionManager.isConnected.mockReturnValue(true);
    mockConnectionManager.cleanupUserData.mockImplementation(async (machineId: string) =>
      machineId === 'machine-1'
        ? {
            freed_space: 100,
            deleted_count: 1,
            skipped_user_ids: [7],
            details: [{ user_id: 8, freed_space: 100, deleted: true }],
          }
        : {
            freed_space: 50,
            deleted_count: 1,
            skipped_user_ids: [7, 9],
            details: [{ user_id: 8, freed_space: 50, deleted: true }],
          }
    );

    const result = await cleanupClusterUserData({ userIds: [7, 8, 9], type: 'sessions' });

    expect(result.freedSpace).toBe(150);
    expect(result.deletedCount).toBe(2);
    expect(result.activeSkippedUserIds).toEqual([7, 9]);
    expect(result.skippedMachines).toEqual([]);
    expect(result.machineResults.map((machine) => machine.machineId).sort()).toEqual(['machine-1', 'machine-2']);
    // 按用户明细跨机器相加
    const userDetails = result.machineResults.flatMap((machine) => machine.userDetails);
    expect(
      userDetails.filter((detail) => detail.userId === 8).reduce((sum, detail) => sum + detail.freedSpace, 0)
    ).toBe(150);
  });

  it('不在线的机器与调用失败的机器都进 skippedMachines，接口不失败', async () => {
    // machine-1 在线但旧版机器端回 UNIMPLEMENTED，machine-2 不在线
    const unimplemented = Object.assign(new Error('Method CleanupUserData unimplemented'), { code: 12 });
    mockConnectionManager.cleanupUserData.mockRejectedValue(unimplemented);

    const result = await cleanupClusterUserData({ userIds: [7], type: 'shared', olderThanDays: 30 });

    expect(result.skippedMachines).toEqual([
      { machineId: 'machine-1', machineName: 'machine-one' },
      { machineId: 'machine-2', machineName: 'machine-two' },
    ]);
    expect(result.freedSpace).toBe(0);
    expect(result.activeSkippedUserIds).toEqual([]);
  });

  it('下发的参数原样透传（type / user_ids / olderThanDays）', async () => {
    mockConnectionManager.isConnected.mockReturnValue(true);
    mockConnectionManager.cleanupUserData.mockResolvedValue({
      freed_space: 0,
      deleted_count: 0,
      skipped_user_ids: [],
      details: [],
    });

    await cleanupClusterUserData({ userIds: [7], type: 'shared', olderThanDays: 45 });

    expect(mockConnectionManager.cleanupUserData).toHaveBeenCalledWith('machine-1', {
      userIds: [7],
      type: 'shared',
      olderThanDays: 45,
    });
  });
});
