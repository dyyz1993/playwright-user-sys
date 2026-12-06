/**
 * MachineModel.findAvailable 启动失败熔断用例
 * 验证处于熔断冷却的机器会被剔除、全部冷却时直接拒绝、熔断过滤先于负载过滤
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { MachineModel, AllMachinesTrippedError } from '../../../models/machine.model.js';
import { clearAllTables } from '../../helpers/database.js';

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    getAllConnectedMachines: vi.fn(() => []),
  },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// 宿主机全局 CPU 只在内存态（心跳写入）；这里由各用例按需指定，默认全部未知
vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: { getMachine: vi.fn() },
}));

// 心跳追踪器：所有机器都是"刚刚"收到心跳
vi.mock('../../../services/machine-heartbeat-tracker.service.js', () => ({
  getLastHeartbeatAt: vi.fn(),
}));

// 熔断器：由各用例指定哪些机器处于冷却、各自还剩多久
const breakerMock = vi.hoisted(() => ({
  trippedIds: [] as string[],
  remainingMs: {} as Record<string, number>,
}));

vi.mock('../../../services/machine-circuit-breaker.service.js', () => ({
  machineBreaker: {
    getTrippedMachineIds: vi.fn(() => breakerMock.trippedIds),
    getCooldownRemainingMs: vi.fn((machineId: string) => breakerMock.remainingMs[machineId] ?? 0),
  },
}));

async function seedMachine(
  id: string,
  metrics: { cpu?: number; memory?: number; instanceCount?: number; maxInstances?: number }
): Promise<void> {
  await MachineModel.register({
    id,
    hostname: `host-${id}`,
    ip: '127.0.0.1',
    instanceCount: metrics.instanceCount ?? 0,
    maxInstances: metrics.maxInstances ?? 10,
  });
  await db('machines')
    .where({ id })
    .update({
      cpu_usage: metrics.cpu ?? 0,
      memory_usage: metrics.memory ?? 0,
    });
}

describe('MachineModel.findAvailable - 启动失败熔断', () => {
  const NOW = new Date('2026-12-05T00:00:00.000Z').getTime();
  const options = { cpuThreshold: 85, memoryThreshold: 90, now: NOW, maxMetricAgeMs: 90000 };

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    vi.clearAllMocks();
    breakerMock.trippedIds = [];
    breakerMock.remainingMs = {};
    const { getLastHeartbeatAt } = await import('../../../services/machine-heartbeat-tracker.service.js');
    vi.mocked(getLastHeartbeatAt).mockReturnValue(NOW);
    const breakerModule = await import('../../../services/machine-circuit-breaker.service.js');
    vi.mocked(breakerModule.machineBreaker.getTrippedMachineIds).mockImplementation(() => breakerMock.trippedIds);
    vi.mocked(breakerModule.machineBreaker.getCooldownRemainingMs).mockImplementation(
      (machineId: string) => breakerMock.remainingMs[machineId] ?? 0
    );
  });

  it('有机器在冷却时选另一台（即使另一台实例数更多）', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { instanceCount: 0 });
    await seedMachine('machine-002', { instanceCount: 5 });
    breakerMock.trippedIds = ['machine-001'];

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-002');
    const { logger } = await import('@shared/utils/logger.js');
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('启动失败熔断'));
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('machine-001'));
  });

  it('全部冷却时直接拒绝：抛 AllMachinesTrippedError，不回退到冷却中的机器', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { instanceCount: 0 });
    await seedMachine('machine-002', { instanceCount: 2 });
    breakerMock.trippedIds = ['machine-001', 'machine-002'];
    breakerMock.remainingMs = { 'machine-001': 12_000, 'machine-002': 45_000 };
    const { logger } = await import('@shared/utils/logger.js');

    await expect(MachineModel.findAvailable(options)).rejects.toBeInstanceOf(AllMachinesTrippedError);

    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('所有 2 台有容量的机器都在熔断冷却中'));
    // 没有任何一台被选中
    expect(vi.mocked(logger.info)).not.toHaveBeenCalledWith(expect.stringContaining('选择机器'));
  });

  it('可重试时间取候选机器里最早恢复的那台', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { instanceCount: 0 });
    await seedMachine('machine-002', { instanceCount: 2 });
    breakerMock.trippedIds = ['machine-001', 'machine-002'];
    breakerMock.remainingMs = { 'machine-001': 45_000, 'machine-002': 12_400 };

    const error = await MachineModel.findAvailable(options).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AllMachinesTrippedError);
    expect((error as AllMachinesTrippedError).retryAfterMs).toBe(12_400);
    expect((error as Error).message).toContain('约 13 秒后重试');
  });

  it('只有一台机器时熔断同样生效（单机部署）', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001']);
    await seedMachine('machine-001', { instanceCount: 0 });
    breakerMock.trippedIds = ['machine-001'];
    breakerMock.remainingMs = { 'machine-001': 8_000 };

    await expect(MachineModel.findAvailable(options)).rejects.toBeInstanceOf(AllMachinesTrippedError);
  });

  it('熔断过滤先于负载过滤：冷却机器过载、剩余机器不过载时正常选剩余机器', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 95, instanceCount: 0 });
    await seedMachine('machine-002', { cpu: 10, instanceCount: 3 });
    breakerMock.trippedIds = ['machine-001'];
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-002');
    // 熔断剔除后还剩健康机器，不应触发"所有机器都过载"的回退
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalledWith(expect.stringContaining('都超过阈值'));
  });

  // issue #100：默认改成拒绝（拒绝时同样只算熔断后剩下的候选，见 machine-find-available-overloaded.test.ts FO-05）；
  // 这里验证开关关闭时仍回退到剩余机器
  it('熔断过滤先于负载过滤：剩余机器过载且开关关闭时回退到剩余机器，不会把冷却机器捞回来', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 10, instanceCount: 0 });
    await seedMachine('machine-002', { cpu: 99, instanceCount: 3 });
    breakerMock.trippedIds = ['machine-001'];
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable({ ...options, rejectWhenOverloaded: false });

    // machine-002 过载但它是唯一没熔断的机器，回退到它（按实例数）
    expect(available?.id).toBe('machine-002');
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('所有 1 台有容量的机器'));
  });

  it('熔断列表里有不在候选中的机器时不影响', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001']);
    await seedMachine('machine-001', { instanceCount: 0 });
    breakerMock.trippedIds = ['machine-999'];
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-001');
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalledWith(expect.stringContaining('启动失败熔断'));
  });

  it('没有机器冷却时不产生熔断相关日志', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001']);
    await seedMachine('machine-001', { instanceCount: 0 });
    const { logger } = await import('@shared/utils/logger.js');

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-001');
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();
  });
});
