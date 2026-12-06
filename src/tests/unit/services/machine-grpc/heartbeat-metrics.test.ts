/**
 * handleHeartbeat 指标落库用例
 * 验证心跳里的 CPU / 内存 / 磁盘使用率都写进 machines 表
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Heartbeat } from '../../../../shared/types/grpc.js';

vi.mock('../../../../models/machine.model.js', () => ({
  MachineModel: {
    findById: vi.fn(),
    update: vi.fn().mockResolvedValue(null),
    syncInstanceCount: vi.fn().mockResolvedValue(false),
  },
  // 模块级导出：心跳末尾的过载回收判断会调它，返回空串 = 不过载
  describeMetricOverload: vi.fn(() => ''),
}));

// touchMachineHeartbeat（心跳先写内存，防数据库卡顿误判离线）在指标落库之前执行，给个空实现
vi.mock('../../../../services/memory-store.service.js', () => ({
  memoryStore: {
    updateMachineStatus: vi.fn(),
    touchMachineHeartbeat: vi.fn().mockReturnValue(true),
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

describe('ConnectionMessageHandler.handleHeartbeat 指标落库', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { MachineModel } = await import('../../../../models/machine.model.js');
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

  async function sendHeartbeat(diskUsage?: number): Promise<void> {
    const { ConnectionMessageHandler } =
      await import('../../../../services/machine-grpc/connection-message-handler.js');
    const heartbeat: Heartbeat = {
      timestamp: Date.now(),
      cpu_usage: 42.5,
      memory_usage: 61.25,
      active_sessions: 3,
    };
    if (diskUsage !== undefined) {
      heartbeat.disk_usage = diskUsage;
    }
    const handler = new ConnectionMessageHandler({} as never);
    await handler.handle('machine-001', { machine_id: 'machine-001', heartbeat });
  }

  it('心跳带 disk_usage 时一并落库', async () => {
    await sendHeartbeat(73.4);
    const { MachineModel } = await import('../../../../models/machine.model.js');

    expect(vi.mocked(MachineModel.update)).toHaveBeenCalledTimes(1);
    // 实例数不再由指标落库直接覆盖，改由 syncInstanceCount 校正（issue #76）
    expect(vi.mocked(MachineModel.update)).toHaveBeenCalledWith('machine-001', {
      cpuUsage: 42.5,
      memoryUsage: 61.25,
      status: 'online',
      diskUsage: 73.4,
    });
    expect(vi.mocked(MachineModel.syncInstanceCount)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(MachineModel.syncInstanceCount)).toHaveBeenCalledWith('machine-001', 3);
  });

  it('指标落库抛错时仍会校正实例数，且不影响 noteHeartbeat', async () => {
    const { MachineModel } = await import('../../../../models/machine.model.js');
    const { getLastHeartbeatAt, resetHeartbeatTracker } =
      await import('../../../../services/machine-heartbeat-tracker.service.js');
    resetHeartbeatTracker();
    vi.mocked(MachineModel.update).mockRejectedValueOnce(new Error('db down'));
    const { logger } = await import('@shared/utils/logger.js');
    const before = Date.now();

    await sendHeartbeat();

    expect(vi.mocked(MachineModel.syncInstanceCount)).toHaveBeenCalledWith('machine-001', 3);
    expect(getLastHeartbeatAt('machine-001')).toBeGreaterThanOrEqual(before);
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(expect.stringContaining('处理心跳时出错'), expect.anything());
  });

  it('实例数校正抛错只记日志，不影响 noteHeartbeat 和前面的指标落库', async () => {
    const { MachineModel } = await import('../../../../models/machine.model.js');
    const { getLastHeartbeatAt, resetHeartbeatTracker } =
      await import('../../../../services/machine-heartbeat-tracker.service.js');
    resetHeartbeatTracker();
    vi.mocked(MachineModel.syncInstanceCount).mockRejectedValueOnce(new Error('sessions table locked'));
    const { logger } = await import('@shared/utils/logger.js');
    const before = Date.now();

    await expect(sendHeartbeat()).resolves.toBeUndefined();

    expect(vi.mocked(MachineModel.update)).toHaveBeenCalledTimes(1);
    expect(getLastHeartbeatAt('machine-001')).toBeGreaterThanOrEqual(before);
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      expect.stringContaining('按心跳校正实例数失败'),
      expect.anything()
    );
  });

  it('心跳不带 disk_usage 时不写 diskUsage', async () => {
    await sendHeartbeat();
    const { MachineModel } = await import('../../../../models/machine.model.js');

    expect(vi.mocked(MachineModel.update)).toHaveBeenCalledTimes(1);
    const data = vi.mocked(MachineModel.update).mock.calls[0][1];
    expect(data).not.toHaveProperty('diskUsage');
    expect(data.diskUsage).toBeUndefined();
  });

  it('disk_usage 是 NaN / Infinity 时忽略', async () => {
    // 这样的心跳在 handle() 入口就会被 heartbeatSchema 拦下；这里直接调内部方法，
    // 确认落库这一层对非有限的 disk_usage 也有一道防线
    const { ConnectionMessageHandler } =
      await import('../../../../services/machine-grpc/connection-message-handler.js');
    const internal = new ConnectionMessageHandler({} as never) as unknown as {
      handleHeartbeat(_machineId: string, _heartbeat: Heartbeat): Promise<void>;
    };
    const base: Heartbeat = { timestamp: Date.now(), cpu_usage: 42.5, memory_usage: 61.25, active_sessions: 3 };

    await internal.handleHeartbeat('machine-001', { ...base, disk_usage: Number.NaN });
    const { MachineModel } = await import('../../../../models/machine.model.js');
    expect(vi.mocked(MachineModel.update).mock.calls[0][1].diskUsage).toBeUndefined();

    vi.clearAllMocks();
    await internal.handleHeartbeat('machine-001', { ...base, disk_usage: Number.POSITIVE_INFINITY });
    expect(vi.mocked(MachineModel.update).mock.calls[0][1].diskUsage).toBeUndefined();
  });
});
