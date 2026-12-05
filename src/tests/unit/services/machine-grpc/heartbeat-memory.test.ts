/**
 * 心跳时刻不依赖数据库（生产事故 2026-12-05 取证）
 *
 * MySQL 断连、Knex 拿连接卡住时，机器的 gRPC 流和心跳都是通的。
 * handleHeartbeat 必须先把心跳写进内存，再做查库 / 落库，
 * 否则内存里的 last_heartbeat 不更新，checkMachineStatus 会把活着的机器误判为离线。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('../../../../models/machine.model.js', () => ({
  MachineModel: {
    findById: vi.fn(),
    update: vi.fn(),
    syncInstanceCount: vi.fn().mockResolvedValue(false),
  },
  // 模块级导出：心跳末尾的过载回收判断会调它，返回空串 = 不过载
  describeMetricOverload: vi.fn(() => ''),
}));

vi.mock('../../../../services/machine-offline.service.js', () => ({
  handleMachineOfflineSessions: vi.fn().mockResolvedValue(0),
}));

vi.mock('../../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    getAllConnectedMachines: vi.fn().mockReturnValue([]),
    getActiveConnections: vi.fn().mockReturnValue([]),
    sendHeartbeatRequestsToAll: vi.fn(),
  },
}));

import { MachineModel } from '../../../../models/machine.model.js';
import { ConnectionMessageHandler } from '../../../../services/machine-grpc/connection-message-handler.js';
import { memoryStore } from '../../../../services/memory-store.service.js';
import { checkMachineStatus } from '../../../../services/machine-monitor.service.js';
import { handleMachineOfflineSessions } from '../../../../services/machine-offline.service.js';

const STALE = () => new Date(Date.now() - 5 * 60 * 1000);

function seedMachine() {
  memoryStore.updateMachineStatus({
    machine_id: 'm1',
    name: 'host-1',
    ip: '127.0.0.1',
    grpc_port: 50052,
    proxy_port: 8080,
    cpu_usage: 0,
    memory_usage: 0,
    disk_space: 0,
    active_sessions: 2,
    max_sessions: 10,
    last_heartbeat: STALE(),
  });
}

/** 消息先过 heartbeatSchema（#68），timestamp 是必填项 */
const HEARTBEAT: Record<string, number> = {
  timestamp: Date.now(),
  cpu_usage: 41.5,
  memory_usage: 55.25,
  disk_usage: 63,
  active_sessions: 3,
};

describe('handleHeartbeat：心跳时刻先写内存', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    memoryStore.removeMachine('m1');
    seedMachine();
  });

  it('查库挂起时 last_heartbeat 和指标已更新，online 仍为 true', async () => {
    vi.mocked(MachineModel.findById).mockReturnValue(new Promise(() => undefined)); // 永不返回

    const handler = new ConnectionMessageHandler({} as never);
    const pending = handler.handle('m1', { heartbeat: HEARTBEAT });

    await new Promise((resolve) => setTimeout(resolve, 20));

    const machine = memoryStore.getAllMachines().find((m) => m.machine_id === 'm1');
    expect(machine).toBeDefined();
    expect(Date.now() - machine!.last_heartbeat.getTime()).toBeLessThan(5000);
    expect(machine!.online).toBe(true);
    expect(machine!.cpu_usage).toBe(41.5);
    expect(machine!.memory_usage).toBe(55.25);
    expect(machine!.disk_space).toBe(63);
    expect(machine!.active_sessions).toBe(3);

    // 查库还卡着，落库尚未执行
    expect(MachineModel.update).not.toHaveBeenCalled();
    void pending;
  });

  it('查库卡住后跑 checkMachineStatus 不会标记离线、不会触发离线会话处理', async () => {
    vi.mocked(MachineModel.findById).mockReturnValue(new Promise(() => undefined));

    const handler = new ConnectionMessageHandler({} as never);
    void handler.handle('m1', { heartbeat: HEARTBEAT });
    await new Promise((resolve) => setTimeout(resolve, 20));

    await checkMachineStatus();

    expect(memoryStore.getAllMachines().find((m) => m.machine_id === 'm1')!.online).toBe(true);
    expect(MachineModel.update).not.toHaveBeenCalledWith('m1', { status: 'offline' });
    expect(handleMachineOfflineSessions).not.toHaveBeenCalled();
  });

  it('查库抛错时 last_heartbeat 和指标仍然已更新', async () => {
    vi.mocked(MachineModel.findById).mockRejectedValue(new Error('Connection lost: The server closed the connection'));

    const handler = new ConnectionMessageHandler({} as never);
    await handler.handle('m1', { heartbeat: HEARTBEAT });

    const machine = memoryStore.getAllMachines().find((m) => m.machine_id === 'm1');
    expect(Date.now() - machine!.last_heartbeat.getTime()).toBeLessThan(5000);
    expect(machine!.online).toBe(true);
    expect(machine!.cpu_usage).toBe(41.5);
  });

  it('内存里没有这台机器时不创建、不抛错（保持现有行为）', async () => {
    memoryStore.removeMachine('m1');
    vi.mocked(MachineModel.findById).mockRejectedValue(new Error('db down'));

    const handler = new ConnectionMessageHandler({} as never);
    await handler.handle('m2', { heartbeat: HEARTBEAT });

    expect(memoryStore.getAllMachines().find((m) => m.machine_id === 'm2')).toBeUndefined();
  });

  it('数据库正常时仍会查库并落库，内存字段保持心跳带来的值', async () => {
    vi.mocked(MachineModel.findById).mockResolvedValue({
      id: 'm1',
      hostname: 'host-1',
      ip: '127.0.0.1',
      grpcPort: 50052,
      proxyPort: 8080,
      maxInstances: 10,
      instanceCount: 3,
    } as never);
    vi.mocked(MachineModel.update).mockResolvedValue(null);

    const handler = new ConnectionMessageHandler({} as never);
    await handler.handle('m1', { heartbeat: HEARTBEAT });

    expect(MachineModel.findById).toHaveBeenCalledWith('m1');
    expect(MachineModel.update).toHaveBeenCalledWith('m1', {
      cpuUsage: 41.5,
      memoryUsage: 55.25,
      diskUsage: 63,
      status: 'online',
    });
    // 实例数不再随指标无条件覆盖，改为在落库之后单独校正
    expect(MachineModel.syncInstanceCount).toHaveBeenCalledWith('m1', 3);
    const machine = memoryStore.getAllMachines().find((m) => m.machine_id === 'm1');
    expect(Date.now() - machine!.last_heartbeat.getTime()).toBeLessThan(5000);
    expect(machine!.active_sessions).toBe(3);
  });
});

describe('memoryStore.touchMachineHeartbeat', () => {
  beforeEach(() => {
    memoryStore.removeMachine('m1');
    seedMachine();
  });

  it('只更新心跳时刻和指标，保留其它字段与 online 状态', () => {
    memoryStore.markMachineOffline('m1');
    const emitSpy = vi.spyOn(memoryStore, 'emit');
    const before = memoryStore.getAllMachines().find((m) => m.machine_id === 'm1')!;

    const touched = memoryStore.touchMachineHeartbeat('m1', HEARTBEAT);

    const after = memoryStore.getAllMachines().find((m) => m.machine_id === 'm1')!;
    expect(touched).toBe(true);
    expect(Date.now() - after.last_heartbeat.getTime()).toBeLessThan(5000);
    expect(after.cpu_usage).toBe(41.5);
    expect(after.disk_space).toBe(63);
    expect(after.active_sessions).toBe(3);
    // 不该发生的事：不改在线状态、不丢字段、不发事件
    expect(after.online).toBe(false);
    expect(after).toEqual({
      ...before,
      last_heartbeat: after.last_heartbeat,
      ...{ cpu_usage: 41.5, memory_usage: 55.25, disk_space: 63, active_sessions: 3 },
    });
    expect(emitSpy).not.toHaveBeenCalled();
    emitSpy.mockRestore();
  });

  it('机器不在内存里时返回 false，不创建', () => {
    expect(memoryStore.touchMachineHeartbeat('nope', HEARTBEAT)).toBe(false);
    expect(memoryStore.getAllMachines().find((m) => m.machine_id === 'nope')).toBeUndefined();
  });

  it('心跳没带指标时保留原有指标', () => {
    memoryStore.touchMachineHeartbeat('m1', {});
    const after = memoryStore.getAllMachines().find((m) => m.machine_id === 'm1')!;
    expect(after.active_sessions).toBe(2);
    expect(Date.now() - after.last_heartbeat.getTime()).toBeLessThan(5000);
  });
});
