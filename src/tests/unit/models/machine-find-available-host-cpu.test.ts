/**
 * MachineModel.findAvailable「宿主机全局 CPU 只用来降权」用例（issue #119）
 *
 * 过载判定只看机器自己的 cpu_usage / memory_usage；宿主机全局 CPU（host_cpu_usage，内存态）只在实例数相同的机器之间
 * 影响先后：宿主机 CPU 低的先选，未知的（旧机器端不报）按 0 不降权
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { MachineModel, AllMachinesOverloadedError } from '../../../models/machine.model.js';
import { clearAllTables } from '../../helpers/database.js';

const mockHostCpu = vi.hoisted(() => new Map<string, number | undefined>());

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

vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: {
    getMachine: vi.fn((id: string) => (mockHostCpu.has(id) ? { host_cpu_usage: mockHostCpu.get(id) } : undefined)),
  },
}));

async function seedMachine(
  id: string,
  metrics: { cpu?: number; memory?: number; instanceCount?: number; hostCpu?: number }
): Promise<void> {
  await MachineModel.register({
    id,
    hostname: `host-${id}`,
    ip: '127.0.0.1',
    instanceCount: metrics.instanceCount ?? 0,
    maxInstances: 10,
  });
  await db('machines')
    .where({ id })
    .update({ cpu_usage: metrics.cpu ?? 0, memory_usage: metrics.memory ?? 0 });
  if (metrics.hostCpu !== undefined) {
    mockHostCpu.set(id, metrics.hostCpu);
  }
}

describe('MachineModel.findAvailable - 宿主机 CPU 只降权', () => {
  const NOW = new Date('2026-12-05T00:00:00.000Z').getTime();
  const options = { cpuThreshold: 85, memoryThreshold: 90, now: NOW, maxMetricAgeMs: 90000 };
  const { getAllConnectedMachines } = vi.hoisted(() => ({ getAllConnectedMachines: vi.fn(() => []) }));

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    vi.clearAllMocks();
    mockHostCpu.clear();
    const { getLastHeartbeatAt } = await import('../../../services/machine-heartbeat-tracker.service.js');
    vi.mocked(getLastHeartbeatAt).mockReturnValue(NOW);
    const { connectionManager } = await import('../../../services/machine-grpc/index.js');
    vi.mocked(connectionManager.getAllConnectedMachines).mockReturnValue([]);
    vi.mocked(connectionManager.getAllConnectedMachines).mockImplementation(getAllConnectedMachines);
  });

  function connected(...ids: string[]) {
    getAllConnectedMachines.mockReturnValue(ids);
  }

  it('HC-10: 自身 CPU 低、宿主机 CPU 很高：不被「因负载过高跳过」，照常可选', async () => {
    connected('machine-001', 'machine-002');
    await seedMachine('machine-001', { cpu: 10, memory: 20, instanceCount: 0, hostCpu: 98 });
    await seedMachine('machine-002', { cpu: 15, memory: 20, instanceCount: 1, hostCpu: 5 });
    const { logger } = await import('@shared/utils/logger.js');

    const available = await MachineModel.findAvailable(options);

    // 实例数少的优先，宿主机 98% 不影响
    expect(available?.id).toBe('machine-001');
    expect(vi.mocked(logger.info)).not.toHaveBeenCalledWith(expect.stringContaining('因负载过高跳过'));
  });

  it('HC-11: 只有一台机器且宿主机 CPU 99%：不会判「全部过载」，不拒绝', async () => {
    connected('machine-001');
    await seedMachine('machine-001', { cpu: 3, memory: 20, hostCpu: 99 });

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-001');
  });

  it('HC-12: 自身 CPU 高 → 仍然判过载（旧行为保留），宿主机再低也不影响', async () => {
    connected('machine-001', 'machine-002');
    await seedMachine('machine-001', { cpu: 96, memory: 20, hostCpu: 0 });
    await seedMachine('machine-002', { cpu: 10, memory: 20, hostCpu: 0 });
    const { logger } = await import('@shared/utils/logger.js');

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-002');
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      expect.stringContaining('因负载过高跳过 1 台机器: machine-001 (cpu 96%)')
    );
  });

  it('HC-13: 实例数相同时宿主机 CPU 低的先被选', async () => {
    connected('machine-001', 'machine-002');
    await seedMachine('machine-001', { cpu: 10, instanceCount: 2, hostCpu: 90 });
    await seedMachine('machine-002', { cpu: 10, instanceCount: 2, hostCpu: 30 });

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-002');

    // 调过来：这次 machine-001 的宿主机更空闲
    mockHostCpu.set('machine-001', 10);
    mockHostCpu.set('machine-002', 60);
    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-001');
  });

  it('HC-14: 实例数仍然优先于宿主机 CPU：实例数少的机器宿主机再忙也先选', async () => {
    connected('machine-001', 'machine-002');
    await seedMachine('machine-001', { cpu: 10, instanceCount: 0, hostCpu: 99 });
    await seedMachine('machine-002', { cpu: 10, instanceCount: 1, hostCpu: 1 });

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-001');
  });

  it('HC-15: 宿主机 CPU 未知的机器不会被排到最后：未知当 0，和已知低负载的机器同实例数时它先选', async () => {
    connected('machine-001', 'machine-002');
    await seedMachine('machine-001', { cpu: 10, instanceCount: 1 });
    await seedMachine('machine-002', { cpu: 10, instanceCount: 1, hostCpu: 5 });

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-001');

    // 未知的那台 id 排在后面：仍然先选它（id 只是最后的兜底）
    mockHostCpu.clear();
    await seedMachine('machine-003', { cpu: 10, instanceCount: 1, hostCpu: 5 });
    connected('machine-002', 'machine-003');
    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-002');
  });

  it('HC-16: 宿主机 CPU 都未知时按 id 稳定排序（原行为）', async () => {
    connected('machine-002', 'machine-003', 'machine-001');
    await seedMachine('machine-001', { cpu: 10, instanceCount: 1 });
    await seedMachine('machine-002', { cpu: 10, instanceCount: 1 });
    await seedMachine('machine-003', { cpu: 10, instanceCount: 1 });

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-001');
    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-001');
  });

  it('HC-17: 宿主机 CPU 相同时结果确定（按 id 兜底）', async () => {
    connected('machine-002', 'machine-001');
    await seedMachine('machine-002', { cpu: 10, instanceCount: 1, hostCpu: 40 });
    await seedMachine('machine-001', { cpu: 10, instanceCount: 1, hostCpu: 40 });

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-001');
  });

  it('HC-18: 开关关闭、全部过载回退时也按同样的先后（实例数 → 宿主机 CPU → id）', async () => {
    connected('machine-001', 'machine-002');
    await seedMachine('machine-001', { cpu: 96, instanceCount: 0, hostCpu: 95 });
    await seedMachine('machine-002', { cpu: 96, instanceCount: 0, hostCpu: 20 });

    expect((await MachineModel.findAvailable({ ...options, rejectWhenOverloaded: false }))?.id).toBe('machine-002');
  });

  it('HC-19: 开关打开、自身都过载时照旧拒绝：宿主机 CPU 低不改变过载判定', async () => {
    connected('machine-001', 'machine-002');
    await seedMachine('machine-001', { cpu: 96, hostCpu: 0 });
    await seedMachine('machine-002', { cpu: 96, hostCpu: 0 });

    await expect(MachineModel.findAvailable(options)).rejects.toBeInstanceOf(AllMachinesOverloadedError);
  });

  it('HC-20: 降权只算没过载的候选：宿主机最低的那台自身过载时选另一台', async () => {
    connected('machine-001', 'machine-002');
    await seedMachine('machine-001', { cpu: 10, instanceCount: 1, hostCpu: 80 });
    await seedMachine('machine-002', { cpu: 99, instanceCount: 1, hostCpu: 1 });

    expect((await MachineModel.findAvailable(options))?.id).toBe('machine-001');
  });

  it('HC-21: 选中机器的日志带上宿主机 CPU（未知时不带）', async () => {
    connected('machine-001');
    await seedMachine('machine-001', { cpu: 10, instanceCount: 1, hostCpu: 37.5 });
    const { logger } = await import('@shared/utils/logger.js');

    await MachineModel.findAvailable(options);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith('选择机器: machine-001, 当前实例数: 1/10, 宿主机 CPU 37.5%');

    vi.clearAllMocks();
    mockHostCpu.clear();
    await MachineModel.findAvailable(options);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith('选择机器: machine-001, 当前实例数: 1/10');
  });
});
