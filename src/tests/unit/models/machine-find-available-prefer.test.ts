/**
 * MachineModel.findAvailable 会话亲和用例（feat/session-affinity）
 *
 * preferMachineId 的语义：通过全部现有过滤（在线 / 并发槽 / 熔断 / 过载）之后的候选里，
 * 优先选它（不看实例数 / 宿主机 CPU 排序）；不在候选里就回退为按负载分配，
 * 亲和绝不绕过任何保护（熔断、过载拒绝照旧）。
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { MachineModel, AllMachinesOverloadedError, AllMachinesTrippedError } from '../../../models/machine.model.js';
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

const NOW = new Date('2026-12-09T00:00:00.000Z').getTime();
const options = { cpuThreshold: 85, memoryThreshold: 90, now: NOW, maxMetricAgeMs: 90000 };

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
      last_seen: new Date(),
    });
}

async function connectedMachines(ids: string[]): Promise<void> {
  const grpcModule = await import('../../../services/machine-grpc/index.js');
  vi.mocked(grpcModule.connectionManager.getAllConnectedMachines).mockReturnValue(ids);
}

describe('MachineModel.findAvailable - preferMachineId（会话亲和）', () => {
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

  it('AFF-M1: 偏好机器在候选中 → 优先选它，即使它实例数更多', async () => {
    await connectedMachines(['aff-machine-busy', 'aff-machine-idle']);
    await seedMachine('aff-machine-busy', { instanceCount: 6, maxInstances: 10 });
    await seedMachine('aff-machine-idle', { instanceCount: 0, maxInstances: 10 });

    const available = await MachineModel.findAvailable({ ...options, preferMachineId: 'aff-machine-busy' });

    expect(available?.id).toBe('aff-machine-busy');
  });

  it('AFF-M2: 偏好机器不在线（不在连接集合）→ 回退为按负载分配', async () => {
    await connectedMachines(['aff-machine-1', 'aff-machine-2']);
    await seedMachine('aff-machine-1', { instanceCount: 0 });
    await seedMachine('aff-machine-2', { instanceCount: 0 });

    const available = await MachineModel.findAvailable({ ...options, preferMachineId: 'aff-machine-gone' });

    expect(available?.id).toBe('aff-machine-1');
  });

  it('AFF-M3: 偏好机器并发槽已满 → 回退为按负载分配', async () => {
    await connectedMachines(['aff-machine-full', 'aff-machine-room']);
    await seedMachine('aff-machine-full', { instanceCount: 10, maxInstances: 10 });
    await seedMachine('aff-machine-room', { instanceCount: 3, maxInstances: 10 });

    const available = await MachineModel.findAvailable({ ...options, preferMachineId: 'aff-machine-full' });

    expect(available?.id).toBe('aff-machine-room');
  });

  it('AFF-M4: 偏好机器熔断冷却中 → 不因亲和破例，选没熔断的那台', async () => {
    await connectedMachines(['aff-machine-tripped', 'aff-machine-ok']);
    await seedMachine('aff-machine-tripped', { instanceCount: 0 });
    await seedMachine('aff-machine-ok', { instanceCount: 4, maxInstances: 10 });
    breakerMock.trippedIds = ['aff-machine-tripped'];
    breakerMock.remainingMs = { 'aff-machine-tripped': 60000 };

    const available = await MachineModel.findAvailable({ ...options, preferMachineId: 'aff-machine-tripped' });

    expect(available?.id).toBe('aff-machine-ok');
  });

  it('AFF-M4b: 只剩偏好机器一台且它在熔断 → 照样抛 AllMachinesTrippedError（熔断优先于亲和）', async () => {
    await connectedMachines(['aff-machine-tripped']);
    await seedMachine('aff-machine-tripped', { instanceCount: 0 });
    breakerMock.trippedIds = ['aff-machine-tripped'];
    breakerMock.remainingMs = { 'aff-machine-tripped': 60000 };

    await expect(
      MachineModel.findAvailable({ ...options, preferMachineId: 'aff-machine-tripped' })
    ).rejects.toBeInstanceOf(AllMachinesTrippedError);
  });

  it('AFF-M5: 所有机器都过载且 rejectWhenOverloaded → 照样拒绝，不因亲和破例', async () => {
    await connectedMachines(['aff-machine-hot', 'aff-machine-also-hot']);
    await seedMachine('aff-machine-hot', { cpu: 95, instanceCount: 0 });
    await seedMachine('aff-machine-also-hot', { cpu: 92, instanceCount: 0 });

    await expect(
      MachineModel.findAvailable({ ...options, preferMachineId: 'aff-machine-hot', rejectWhenOverloaded: true })
    ).rejects.toBeInstanceOf(AllMachinesOverloadedError);
  });

  it('AFF-M5b: 偏好机器过载、另一台健康 → 选健康的，不因亲和回到过载机器', async () => {
    await connectedMachines(['aff-machine-hot', 'aff-machine-cool']);
    await seedMachine('aff-machine-hot', { cpu: 95, instanceCount: 0 });
    await seedMachine('aff-machine-cool', { cpu: 10, instanceCount: 0 });

    const available = await MachineModel.findAvailable({ ...options, preferMachineId: 'aff-machine-hot' });

    expect(available?.id).toBe('aff-machine-cool');
  });

  it('AFF-M6: 不传偏好 → 行为与原来逐字节一致（按实例数最少选）', async () => {
    await connectedMachines(['aff-machine-a', 'aff-machine-b']);
    await seedMachine('aff-machine-a', { instanceCount: 2, maxInstances: 10 });
    await seedMachine('aff-machine-b', { instanceCount: 0, maxInstances: 10 });

    const available = await MachineModel.findAvailable(options);

    expect(available?.id).toBe('aff-machine-b');
  });

  it('AFF-M7: 全部过载且 rejectWhenOverloaded=false → 过载兜底塞回的候选不认偏好，选实例数最少的', async () => {
    // 生产环境跑 MACHINE_REJECT_WHEN_OVERLOADED=false：全部过载时 findAvailable 会把过载机器
    // 兜底塞回候选。偏好必须在兜底「之前」从未过载候选里认领——兜底塞回来的过载机器不算
    // 「可用」，否则偏好机器哪怕过载、哪怕实例数最多也会被选中，全部过载时还往最熟的那台压
    await connectedMachines(['aff-machine-prefer', 'aff-machine-mid', 'aff-machine-least']);
    await seedMachine('aff-machine-prefer', { cpu: 95, instanceCount: 8, maxInstances: 10 });
    await seedMachine('aff-machine-mid', { cpu: 96, instanceCount: 4, maxInstances: 10 });
    await seedMachine('aff-machine-least', { cpu: 97, instanceCount: 1, maxInstances: 10 });

    const available = await MachineModel.findAvailable({
      ...options,
      preferMachineId: 'aff-machine-prefer',
      rejectWhenOverloaded: false,
    });

    expect(available?.id).toBe('aff-machine-least');
  });
});
