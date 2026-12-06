/**
 * 机器心跳时刻追踪用例
 * 验证 noteHeartbeat / getLastHeartbeatAt / forgetMachine，以及 handleHeartbeat 会记下收到心跳的时刻
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Heartbeat } from '../../../shared/types/grpc.js';

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: {
    findById: vi.fn(),
    update: vi.fn().mockResolvedValue(null),
    syncInstanceCount: vi.fn().mockResolvedValue(false),
  },
}));

// handleHeartbeat 会先 touchMachineHeartbeat；ConnectionPool.remove 会 markMachineOffline 并结算离线会话
vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: {
    updateMachineStatus: vi.fn(),
    touchMachineHeartbeat: vi.fn().mockReturnValue(true),
    markMachineOffline: vi.fn(),
  },
}));

vi.mock('../../../services/machine-offline.service.js', () => ({
  handleMachineOfflineSessions: vi.fn().mockResolvedValue(0),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

async function loadTracker() {
  return import('../../../services/machine-heartbeat-tracker.service.js');
}

describe('machine-heartbeat-tracker', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (await loadTracker()).resetHeartbeatTracker();
  });

  it('noteHeartbeat 后 getLastHeartbeatAt 返回记下的时刻', async () => {
    const tracker = await loadTracker();

    expect(tracker.getLastHeartbeatAt('machine-001')).toBeUndefined();
    tracker.noteHeartbeat('machine-001', 1000);
    expect(tracker.getLastHeartbeatAt('machine-001')).toBe(1000);
  });

  it('重复心跳以最后一次为准', async () => {
    const tracker = await loadTracker();

    tracker.noteHeartbeat('machine-001', 1000);
    tracker.noteHeartbeat('machine-001', 30000);
    expect(tracker.getLastHeartbeatAt('machine-001')).toBe(30000);
  });

  it('不传 now 时取当前时间', async () => {
    const tracker = await loadTracker();
    const before = Date.now();

    tracker.noteHeartbeat('machine-001');

    const at = tracker.getLastHeartbeatAt('machine-001');
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  it('forgetMachine 后查不到', async () => {
    const tracker = await loadTracker();

    tracker.noteHeartbeat('machine-001', 1000);
    tracker.noteHeartbeat('machine-002', 1000);
    tracker.forgetMachine('machine-001');

    expect(tracker.getLastHeartbeatAt('machine-001')).toBeUndefined();
    expect(tracker.getLastHeartbeatAt('machine-002')).toBe(1000);
  });

  it('多台机器互不影响', async () => {
    const tracker = await loadTracker();

    tracker.noteHeartbeat('machine-001', 1000);
    tracker.noteHeartbeat('machine-002', 5000);

    expect(tracker.getLastHeartbeatAt('machine-001')).toBe(1000);
    expect(tracker.getLastHeartbeatAt('machine-002')).toBe(5000);
    expect(tracker.getLastHeartbeatAt('machine-003')).toBeUndefined();
  });
});

describe('ConnectionMessageHandler.handleHeartbeat 记录心跳时刻', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (await loadTracker()).resetHeartbeatTracker();
    const { MachineModel } = await import('../../../models/machine.model.js');
    vi.mocked(MachineModel.findById).mockResolvedValue({
      id: 'machine-001',
      hostname: 'host-1',
      ip: '127.0.0.1',
      grpcPort: 50052,
      proxyPort: 8080,
      cpuUsage: 0,
      memoryUsage: 0,
      diskUsage: 0,
      instanceCount: 0,
      maxInstances: 10,
      status: 'online',
      lastSeen: new Date(),
    });
  });

  async function sendHeartbeat(): Promise<void> {
    const { ConnectionMessageHandler } = await import('../../../services/machine-grpc/connection-message-handler.js');
    const heartbeat: Heartbeat = {
      timestamp: Date.now(),
      cpu_usage: 42.5,
      memory_usage: 61.25,
      active_sessions: 3,
    };
    const handler = new ConnectionMessageHandler({} as never);
    await handler.handle('machine-001', { machine_id: 'machine-001', heartbeat });
  }

  it('收到心跳后能查到心跳时刻', async () => {
    const tracker = await loadTracker();
    expect(tracker.getLastHeartbeatAt('machine-001')).toBeUndefined();
    const before = Date.now();

    await sendHeartbeat();

    const at = tracker.getLastHeartbeatAt('machine-001');
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  it('心跳处理过程中落库出错，仍然记下心跳时刻', async () => {
    const tracker = await loadTracker();
    const { MachineModel } = await import('../../../models/machine.model.js');
    vi.mocked(MachineModel.update).mockRejectedValueOnce(new Error('db down'));

    await sendHeartbeat();

    expect(tracker.getLastHeartbeatAt('machine-001')).toBeDefined();
  });

  it('非心跳消息不记录', async () => {
    const tracker = await loadTracker();
    const { ConnectionMessageHandler } = await import('../../../services/machine-grpc/connection-message-handler.js');
    const handler = new ConnectionMessageHandler({} as never);

    await handler.handle('machine-001', { machine_id: 'machine-001' });

    expect(tracker.getLastHeartbeatAt('machine-001')).toBeUndefined();
  });
});

describe('ConnectionPool.remove 清掉心跳记录', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (await loadTracker()).resetHeartbeatTracker();
  });

  it('机器断线移除连接后查不到心跳记录', async () => {
    const tracker = await loadTracker();
    const { ConnectionPool } = await import('../../../services/machine-grpc/connection-pool.js');
    tracker.noteHeartbeat('machine-001', 1000);
    tracker.noteHeartbeat('machine-002', 1000);

    // remove 是幂等的：池里没有这台机器就直接返回，所以要先把它加进池里
    const pool = new ConnectionPool();
    pool.add('machine-001', { end: vi.fn() } as never);

    await pool.remove('machine-001');

    expect(tracker.getLastHeartbeatAt('machine-001')).toBeUndefined();
    expect(tracker.getLastHeartbeatAt('machine-002')).toBe(1000);
  });
});
