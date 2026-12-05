/**
 * MachineModel.findAvailable「所有候选都过载时拒绝」用例（issue #100）
 * 以及 describeMetricOverload / findFullMachineIds 两个给「资源紧张时回收空闲会话」用的纯查询
 */
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { MachineModel, describeMetricOverload, AllMachinesOverloadedError } from '../../../models/machine.model.js';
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

vi.mock('../../../services/machine-heartbeat-tracker.service.js', () => ({
  getLastHeartbeatAt: vi.fn(),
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
    .update({ cpu_usage: metrics.cpu ?? 0, memory_usage: metrics.memory ?? 0 });
}

describe('MachineModel.findAvailable - 所有候选都过载时拒绝', () => {
  const NOW = new Date('2026-12-05T00:00:00.000Z').getTime();
  const options = { cpuThreshold: 85, memoryThreshold: 90, now: NOW, maxMetricAgeMs: 90000 };
  let envSpy: ReturnType<typeof vi.spyOn> | undefined;

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    vi.clearAllMocks();
    const { getLastHeartbeatAt } = await import('../../../services/machine-heartbeat-tracker.service.js');
    vi.mocked(getLastHeartbeatAt).mockReturnValue(NOW);
    vi.mocked(
      (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
    ).mockReturnValue(['machine-001', 'machine-002']);
    await seedMachine('machine-001', { cpu: 96, memory: 40, instanceCount: 1 });
    await seedMachine('machine-002', { cpu: 20, memory: 93.2, instanceCount: 0 });
  });

  afterEach(() => {
    envSpy?.mockRestore();
    envSpy = undefined;
  });

  it('FO-01: 默认（开关开）候选全部过载时抛 AllMachinesOverloadedError，带机器和原因', async () => {
    const promise = MachineModel.findAvailable(options);

    await expect(promise).rejects.toThrow(AllMachinesOverloadedError);
    await expect(promise).rejects.toThrow('所有 2 台有容量的机器都过载');
    const error = await promise.catch((e: unknown) => e as AllMachinesOverloadedError);
    expect(error.machineIds).toEqual(['machine-001', 'machine-002']);
    expect(error.reasons).toEqual({ 'machine-001': 'cpu 96%', 'machine-002': 'memory 93.2%' });
    expect(error.retryAfterMs).toBe(30000);
    expect(error.message).toContain('cpu 96%');
    expect(error.message).toContain('memory 93.2%');
  });

  it('FO-02: rejectWhenOverloaded: false 时回退为按实例数分配（旧行为），日志保留', async () => {
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable({ ...options, rejectWhenOverloaded: false });

    expect(available?.id).toBe('machine-002');
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('回退为按实例数分配'));
  });

  it('FO-03: 开关默认取 env.MACHINE_REJECT_WHEN_OVERLOADED：为 false 时回退，为 true 时拒绝', async () => {
    const envModule = await import('../../../config/env.js');
    const base = { ...envModule.env };

    envSpy = vi.spyOn(envModule, 'env', 'get').mockReturnValue({ ...base, MACHINE_REJECT_WHEN_OVERLOADED: 'false' });
    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-002');

    envSpy.mockRestore();
    envSpy = vi.spyOn(envModule, 'env', 'get').mockReturnValue({ ...base, MACHINE_REJECT_WHEN_OVERLOADED: 'true' });
    await expect(MachineModel.findAvailable(options)).rejects.toThrow(AllMachinesOverloadedError);
  });

  it('FO-04: 显式 rejectWhenOverloaded 优先于 env 开关', async () => {
    const envModule = await import('../../../config/env.js');
    envSpy = vi
      .spyOn(envModule, 'env', 'get')
      .mockReturnValue({ ...envModule.env, MACHINE_REJECT_WHEN_OVERLOADED: 'false' });
    await expect(MachineModel.findAvailable({ ...options, rejectWhenOverloaded: true })).rejects.toThrow(
      AllMachinesOverloadedError
    );
  });

  it('FO-05: 熔断过滤后才过载的候选全部过载时同样拒绝（只算剩下的候选）', async () => {
    const { machineBreaker } = await import('../../../services/machine-circuit-breaker.service.js');
    vi.spyOn(machineBreaker, 'getTrippedMachineIds').mockReturnValue(['machine-001']);
    await db('machines').where({ id: 'machine-002' }).update({ cpu_usage: 99 });

    const error = await MachineModel.findAvailable(options).catch((e: unknown) => e as AllMachinesOverloadedError);

    expect(error).toBeInstanceOf(AllMachinesOverloadedError);
    expect(error.machineIds).toEqual(['machine-002']);
  });

  it('FO-06: 有一台没过载时照常选它（不回归）', async () => {
    await db('machines').where({ id: 'machine-002' }).update({ memory_usage: 50 });

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-002');
  });

  describe('findFullMachineIds', () => {
    beforeEach(async () => {
      await seedMachine('machine-003', { instanceCount: 10, maxInstances: 10 });
      await seedMachine('machine-000', { instanceCount: 5, maxInstances: 5 });
      await seedMachine('machine-004', { instanceCount: 12, maxInstances: 10 });
      // 已连接、但没满
      await seedMachine('machine-005', { instanceCount: 9, maxInstances: 10 });
      vi.mocked(
        (await import('../../../services/machine-grpc/index.js')).connectionManager.getAllConnectedMachines
      ).mockReturnValue(['machine-004', 'machine-003', 'machine-000', 'machine-005', 'machine-002', 'machine-001']);
      // 满员但未连接：不能挑它去回收（发了也没人收）
      await seedMachine('machine-off', { instanceCount: 10, maxInstances: 10 });
    });

    it('FF-01: 返回已连接且 instance_count >= max_instances 的机器 id，按 id 排序', async () => {
      expect(await MachineModel.findFullMachineIds()).toEqual(['machine-000', 'machine-003', 'machine-004']);
    });

    it('FF-02: 没有满员机器时返回空数组', async () => {
      await db('machines').where({ id: 'machine-003' }).update({ instance_count: 9 });
      await db('machines').where({ id: 'machine-000' }).update({ instance_count: 0 });
      await db('machines').where({ id: 'machine-004' }).update({ instance_count: 0 });

      expect(await MachineModel.findFullMachineIds()).toEqual([]);
    });
  });
});

describe('describeMetricOverload（只看指标数值）', () => {
  const thresholds = { cpuThreshold: 85, memoryThreshold: 90 };

  it('DM-01: 没超阈值返回空串', () => {
    expect(describeMetricOverload(85, 90, thresholds)).toBe('');
    expect(describeMetricOverload(0, 0, thresholds)).toBe('');
  });

  it('DM-02: 刚好等于阈值不算超，超过才算', () => {
    expect(describeMetricOverload(85.01, 90, thresholds)).toBe('cpu 85.01%');
    expect(describeMetricOverload(85, 90.5, thresholds)).toBe('memory 90.5%');
  });

  it('DM-03: 两项都超时用逗号连接', () => {
    expect(describeMetricOverload(96, 93.2, thresholds)).toBe('cpu 96%, memory 93.2%');
  });

  it('DM-04: 不传阈值时用 env 默认值（85 / 90）', async () => {
    const envModule = await import('../../../config/env.js');
    const spy = vi.spyOn(envModule, 'env', 'get').mockReturnValue({ ...envModule.env });
    try {
      expect(describeMetricOverload(86, 10)).toBe('cpu 86%');
      expect(describeMetricOverload(10, 91)).toBe('memory 91%');
      expect(describeMetricOverload(10, 10)).toBe('');
    } finally {
      spy.mockRestore();
    }
  });
});
