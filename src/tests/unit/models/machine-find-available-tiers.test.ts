/**
 * MachineModel.findAvailable 档位 / 机器类型过滤用例（云端浏览器池化调度）
 *
 * 回归底线：所有机器都是主力且 backend 不过滤掉任何机器时，选择结果与改动前完全一致
 * （machine-find-available-load / -overloaded / -breaker / -prefer / -host-cpu 各文件一行不改全绿）。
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

vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: { getMachine: vi.fn() },
}));

vi.mock('../../../services/machine-heartbeat-tracker.service.js', () => ({
  getLastHeartbeatAt: vi.fn(),
}));

// 熔断器：由用例指定哪些机器处于冷却（默认全部正常，多数用例不关心熔断）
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

vi.mock('../../../services/capacity-stats.service.js', () => ({
  recordOverloadOutcome: vi.fn(),
}));

/** 注册一台机器：metrics 控制负载，backend / tier 控制类型与档位（默认 local + primary，等价于改动前的机器） */
async function seedMachine(
  id: string,
  opts: {
    cpu?: number;
    memory?: number;
    instanceCount?: number;
    maxInstances?: number;
    backendType?: 'local' | 'remote';
    schedulingTier?: 'primary' | 'overflow' | 'fallback';
  } = {}
): Promise<void> {
  await MachineModel.register({
    id,
    hostname: `host-${id}`,
    ip: '127.0.0.1',
    instanceCount: opts.instanceCount ?? 0,
    maxInstances: opts.maxInstances ?? 10,
  });
  await db('machines')
    .where({ id })
    .update({
      cpu_usage: opts.cpu ?? 0,
      memory_usage: opts.memory ?? 0,
      backend_type: opts.backendType ?? 'local',
      scheduling_tier: opts.schedulingTier ?? 'primary',
    });
}

async function connected(ids: string[]): Promise<void> {
  const grpcModule = await import('../../../services/machine-grpc/index.js');
  vi.mocked(grpcModule.connectionManager.getAllConnectedMachines).mockReturnValue(ids);
}

describe('MachineModel.findAvailable - 档位与机器类型', () => {
  const NOW = new Date('2026-12-10T00:00:00.000Z').getTime();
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
  });

  it('默认 backend=local：云端机器再多再空也选不到（返回 null）', async () => {
    await connected(['gateway-1']);
    await seedMachine('gateway-1', { backendType: 'remote', schedulingTier: 'fallback' });

    expect(await MachineModel.findAvailable(options)).toBeNull();
  });

  it("backend: 'local' 显式传入与默认一致，云端机器被过滤", async () => {
    await connected(['machine-a', 'gateway-1']);
    await seedMachine('machine-a', { instanceCount: 5 });
    await seedMachine('gateway-1', { backendType: 'remote', schedulingTier: 'fallback' });

    const available = await MachineModel.findAvailable({ ...options, backend: 'local' });
    expect(available?.id).toBe('machine-a');
  });

  it("backend: 'remote' 只选云端机器", async () => {
    await connected(['machine-a', 'gateway-1']);
    await seedMachine('machine-a');
    await seedMachine('gateway-1', { backendType: 'remote', schedulingTier: 'fallback' });

    const available = await MachineModel.findAvailable({ ...options, backend: 'remote' });
    expect(available?.id).toBe('gateway-1');
  });

  it("backend: 'any' 本地和云端都在候选里：档位优先于实例数（低档优先）", async () => {
    await connected(['machine-a', 'gateway-1']);
    await seedMachine('machine-a', { instanceCount: 2 });
    await seedMachine('gateway-1', { backendType: 'remote', schedulingTier: 'fallback', instanceCount: 0 });

    // 主力（machine-a）有候选时，兜底档的 gateway-1 即使实例数更少也不插队
    const available = await MachineModel.findAvailable({ ...options, backend: 'any' });
    expect(available?.id).toBe('machine-a');
  });

  it('主力满、扩容有空 → 选扩容（不传 tiers 时三档全含，但低档没容量自然落高档）', async () => {
    await connected(['machine-a', 'machine-b']);
    await seedMachine('machine-a', { instanceCount: 1, maxInstances: 1 });
    await seedMachine('machine-b', { schedulingTier: 'overflow' });

    const available = await MachineModel.findAvailable(options);
    expect(available?.id).toBe('machine-b');
  });

  it('三档齐全且低档有空 → 绝不选高档', async () => {
    await connected(['machine-a', 'machine-b', 'machine-c']);
    await seedMachine('machine-a');
    await seedMachine('machine-b', { schedulingTier: 'overflow', instanceCount: 0 });
    await seedMachine('machine-c', { schedulingTier: 'fallback', instanceCount: 0 });

    const available = await MachineModel.findAvailable(options);
    expect(available?.id).toBe('machine-a');
  });

  it('tiers: [primary, overflow] 第一趟：主力满时选扩容，兜底不参与', async () => {
    await connected(['machine-a', 'machine-b', 'machine-c']);
    await seedMachine('machine-a', { instanceCount: 1, maxInstances: 1 });
    await seedMachine('machine-b', { schedulingTier: 'overflow' });
    await seedMachine('machine-c', { schedulingTier: 'fallback' });

    const available = await MachineModel.findAvailable({ ...options, tiers: ['primary', 'overflow'] });
    expect(available?.id).toBe('machine-b');
  });

  it('tiers: [fallback] 第二趟：只有兜底机器时选兜底', async () => {
    await connected(['gateway-1', 'machine-a']);
    await seedMachine('machine-a', { instanceCount: 1, maxInstances: 1 });
    await seedMachine('gateway-1', { backendType: 'remote', schedulingTier: 'fallback' });

    const available = await MachineModel.findAvailable({
      ...options,
      backend: 'remote',
      tiers: ['fallback'],
    });
    expect(available?.id).toBe('gateway-1');
  });

  it('低档全过载、高档有空 → 选高档', async () => {
    await connected(['machine-a', 'machine-b']);
    await seedMachine('machine-a', { cpu: 99 });
    await seedMachine('machine-b', { schedulingTier: 'overflow' });

    const available = await MachineModel.findAvailable(options);
    expect(available?.id).toBe('machine-b');
  });

  it('低档全熔断、高档有空 → 选高档；全熔断照旧抛 AllMachinesTrippedError', async () => {
    await connected(['machine-a', 'machine-b']);
    await seedMachine('machine-a');
    await seedMachine('machine-b', { schedulingTier: 'overflow' });

    // 只熔断低档：高档接住
    breakerMock.trippedIds = ['machine-a'];
    const available = await MachineModel.findAvailable(options);
    expect(available?.id).toBe('machine-b');

    // 全熔断：照旧抛错
    breakerMock.trippedIds = ['machine-a', 'machine-b'];
    await expect(MachineModel.findAvailable(options)).rejects.toThrow('所有机器都在启动失败熔断冷却中');
  });

  it('所有档都过载且 rejectWhenOverloaded=true → 抛错，过载清单只报最低一档', async () => {
    await connected(['machine-a', 'machine-b']);
    await seedMachine('machine-a', { cpu: 99 });
    await seedMachine('machine-b', { schedulingTier: 'overflow', cpu: 99 });

    try {
      await MachineModel.findAvailable(options);
      expect.fail('应当抛出 AllMachinesOverloadedError');
    } catch (error) {
      expect((error as Error).name).toBe('AllMachinesOverloadedError');
      const ids = (error as { machineIds: string[] }).machineIds;
      expect(ids).toEqual(['machine-a']);
      expect(ids).not.toContain('machine-b');
    }
  });

  it('所有档都过载且 rejectWhenOverloaded=false → 回退只把最低一档塞回去', async () => {
    await connected(['machine-a', 'machine-b']);
    await seedMachine('machine-a', { cpu: 99 });
    await seedMachine('machine-b', { schedulingTier: 'overflow', cpu: 99, instanceCount: 3 });
    const { recordOverloadOutcome } = await import('../../../services/capacity-stats.service.js');

    const available = await MachineModel.findAvailable({ ...options, rejectWhenOverloaded: false });

    // 只有最低一档（primary 的 machine-a）被塞回候选
    expect(available?.id).toBe('machine-a');
    expect(recordOverloadOutcome).toHaveBeenCalledWith(['machine-a'], 'fallback');
  });

  it('亲和机器在选定档内 → 选它；在更高一档 → 不认领，回退按负载', async () => {
    await connected(['machine-a', 'machine-b']);
    await seedMachine('machine-a', { instanceCount: 3 });
    await seedMachine('machine-b', { schedulingTier: 'overflow' });

    // 亲和目标 machine-b 是扩容档：默认（主力候选存在）不认领，选主力的 machine-a
    const withinTier = await MachineModel.findAvailable({ ...options, preferMachineId: 'machine-a' });
    expect(withinTier?.id).toBe('machine-a');

    const higherTier = await MachineModel.findAvailable({ ...options, preferMachineId: 'machine-b' });
    expect(higherTier?.id).toBe('machine-a');
  });

  it('所有机器都是主力时行为不变：实例数升序、平票比宿主机 CPU、再按 id', async () => {
    await connected(['machine-002', 'machine-001', 'machine-003']);
    await seedMachine('machine-003', { instanceCount: 2 });
    await seedMachine('machine-001', { instanceCount: 2 });
    await seedMachine('machine-002', { instanceCount: 2 });

    const available = await MachineModel.findAvailable(options);
    expect(available?.id).toBe('machine-001');
  });

  it('全部过载且开关关闭、偏好机器也过载：兜底塞回的过载机器不认偏好，按实例数最少分配', async () => {
    await connected(['machine-a', 'machine-b']);
    await seedMachine('machine-a', { cpu: 95, instanceCount: 8, maxInstances: 10 });
    await seedMachine('machine-b', { cpu: 97, instanceCount: 1, maxInstances: 10 });

    const available = await MachineModel.findAvailable({
      ...options,
      preferMachineId: 'machine-a',
      rejectWhenOverloaded: false,
    });

    expect(available?.id).toBe('machine-b');
  });
});
