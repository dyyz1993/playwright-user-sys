/**
 * MachineModel.findAvailable 负载感知用例
 * 验证分配会话时会避开 CPU / 内存过载的机器（全部过载时默认拒绝，见 machine-find-available-overloaded.test.ts）
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { MachineModel } from '../../../models/machine.model.js';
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

// 心跳追踪器：默认每台机器都是"刚刚"收到心跳（即 NOW），个别用例按需覆盖
vi.mock('../../../services/machine-heartbeat-tracker.service.js', () => ({
  getLastHeartbeatAt: vi.fn(),
}));

/** 注册一台机器并写入负载指标（指标是否新鲜由心跳追踪器 mock 决定，不看 last_seen） */
async function seedMachine(
  id: string,
  metrics: { cpu?: number; memory?: number; instanceCount?: number; maxInstances?: number; lastSeen?: Date }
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
      last_seen: metrics.lastSeen ?? new Date(),
    });
}

describe('MachineModel.findAvailable - 负载感知', () => {
  const NOW = new Date('2026-12-05T00:00:00.000Z').getTime();
  const options = { cpuThreshold: 85, memoryThreshold: 90, now: NOW, maxMetricAgeMs: 90000 };

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    vi.clearAllMocks();
    const { getLastHeartbeatAt } = await import('../../../services/machine-heartbeat-tracker.service.js');
    vi.mocked(getLastHeartbeatAt).mockReturnValue(NOW);
  });

  it('其中一台 CPU 超阈值时选择另一台', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 95, memory: 40 });
    await seedMachine('machine-002', { cpu: 20, memory: 40 });

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-002');
  });

  it('其中一台内存超阈值时选择另一台', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 30, memory: 96 });
    await seedMachine('machine-002', { cpu: 30, memory: 50 });

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-002');
  });

  it('实例数更少的机器过载时，宁可选实例数更多的未过载机器', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 99, instanceCount: 0 });
    await seedMachine('machine-002', { cpu: 10, instanceCount: 5 });

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-002');
  });

  // issue #100：默认改成拒绝（见 machine-find-available-overloaded.test.ts），这里只保留
  // 「开关关时回退到旧行为」这一条
  it('所有机器都过载、开关关闭时仍返回一台（回退）并打 warn', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 95, instanceCount: 1 });
    await seedMachine('machine-002', { memory: 97, instanceCount: 0 });
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable({ ...options, rejectWhenOverloaded: false });

    expect(available?.id).toBe('machine-002');
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('所有 2 台有容量的机器'));
  });

  it('心跳太旧（最后一次心跳距今超过 maxMetricAgeMs）视为未知，不剔除', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 99, memory: 99, instanceCount: 0 });
    await seedMachine('machine-002', { cpu: 10, memory: 10, instanceCount: 3 });
    const { getLastHeartbeatAt } = await import('../../../services/machine-heartbeat-tracker.service.js');
    vi.mocked(getLastHeartbeatAt).mockImplementation((id: string) => (id === 'machine-001' ? NOW - 120 * 1000 : NOW));
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-001');
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalledWith(expect.stringContaining('所有'));
  });

  it('拿不到心跳记录（刚重连还没心跳）视为未知，不剔除', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 99, memory: 99, instanceCount: 0 });
    await seedMachine('machine-002', { cpu: 10, memory: 10, instanceCount: 3 });
    const { getLastHeartbeatAt } = await import('../../../services/machine-heartbeat-tracker.service.js');
    vi.mocked(getLastHeartbeatAt).mockImplementation((id: string) => (id === 'machine-001' ? undefined : NOW));
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-001');
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalledWith(expect.stringContaining('所有'));
  });

  it('新鲜度只看心跳追踪器，数据库 last_seen 很旧也不影响', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    // last_seen 写成一年前，但心跳追踪器说刚刚收到心跳：指标仍然算新鲜
    await seedMachine('machine-001', {
      cpu: 99,
      memory: 99,
      instanceCount: 0,
      lastSeen: new Date(NOW - 365 * 86400 * 1000),
    });
    await seedMachine('machine-002', { cpu: 10, memory: 10, instanceCount: 3 });

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-002');
  });

  it('刚好等于阈值时不算过载', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001']);
    await seedMachine('machine-001', { cpu: 85, memory: 90 });
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('machine-001');
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalledWith(expect.stringContaining('所有'));
  });

  it('阈值设为 100 时任何机器都不算过载', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001']);
    await seedMachine('machine-001', { cpu: 100, memory: 100 });
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable({ ...options, cpuThreshold: 100, memoryThreshold: 100 });

    expect(available?.id).toBe('machine-001');
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalledWith(expect.stringContaining('所有'));
  });

  it('会话数平票时按 id 稳定排序', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-002', 'machine-001', 'machine-003']);
    await seedMachine('machine-003', { instanceCount: 2 });
    await seedMachine('machine-001', { instanceCount: 2 });
    await seedMachine('machine-002', { instanceCount: 2 });

    const first = await MachineModel.findAvailable(options);
    const second = await MachineModel.findAvailable(options);

    expect(first?.id).toBe('machine-001');
    expect(second?.id).toBe('machine-001');
  });

  it('被剔除的机器和原因写进日志', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 91.5 });
    await seedMachine('machine-002', { cpu: 10 });
    const { logger } = await import('@shared/utils/logger.js');

    await MachineModel.findAvailable(options);

    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(expect.stringContaining('machine-001 (cpu 91.5%)'));
  });

  it('没有已连接机器时返回 null', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue([]);

    expect(await MachineModel.findAvailable(options)).toBeNull();
  });

  it('全部满载（即使没过载）时返回 null', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001']);
    await seedMachine('machine-001', { cpu: 10, instanceCount: 10, maxInstances: 10 });

    expect(await MachineModel.findAvailable(options)).toBeNull();
  });

  it('不传参数时使用 env 默认阈值', async () => {
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 86, memory: 10, instanceCount: 0 });
    await seedMachine('machine-002', { cpu: 10, memory: 10, instanceCount: 2 });
    // 不传 now 时用真实当前时间，心跳时刻也要跟着对齐
    const { getLastHeartbeatAt } = await import('../../../services/machine-heartbeat-tracker.service.js');
    vi.mocked(getLastHeartbeatAt).mockReturnValue(Date.now());

    const available = await MachineModel.findAvailable();

    expect(available?.id).toBe('machine-002');
  });
});
