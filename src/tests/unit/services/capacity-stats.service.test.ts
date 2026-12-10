/**
 * issue #107：容量与空闲监控的进程内计数 + 每条心跳一条机器级汇总日志
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { MachineModel, AllMachinesOverloadedError } from '../../../models/machine.model.js';
import { clearAllTables } from '../../helpers/database.js';
import type { Heartbeat } from '../../../shared/types/grpc.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

vi.mock('../../../models/machine.model.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../models/machine.model.js')>();
  // findAvailable / register 用真实实现；handler 路径上的查库和实例数校正换成 mock
  return {
    ...actual,
    MachineModel: Object.assign(actual.MachineModel, {
      findById: vi.fn(),
      update: vi.fn().mockResolvedValue(undefined),
      syncInstanceCount: vi.fn().mockResolvedValue(false),
    }),
  };
});

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: {
    findById: vi.fn(),
    findLastActivityByIds: vi.fn().mockResolvedValue([]),
    touchLastActivity: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: {
    updateMachineStatus: vi.fn(),
    touchMachineHeartbeat: vi.fn().mockReturnValue(true),
    getMachine: vi.fn(),
  },
}));

vi.mock('../../../services/machine-heartbeat-tracker.service.js', () => ({
  getLastHeartbeatAt: vi.fn(),
  noteHeartbeat: vi.fn(),
  // PR-2b：心跳里的活跃会话列表也记一份（兜底清理 sweeper 用），这里不关心内容
  noteHeartbeatSessionList: vi.fn(),
}));

vi.mock('../../../services/session-timeout.service.js', () => ({
  reconcileMachineSessions: vi.fn().mockResolvedValue(0),
}));

const mockReclaimIdleSessions = vi.hoisted(() => vi.fn());
vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    reclaimIdleSessions: mockReclaimIdleSessions,
    getAllConnectedMachines: vi.fn(() => []),
  },
}));

vi.mock('../../../services/session-reclaim.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/session-reclaim.service.js')>();
  // 默认都用真实实现，个别用例会让它们抛错
  return {
    ...actual,
    reclaimIdleSessionsOnMachine: vi.fn(actual.reclaimIdleSessionsOnMachine),
    handleHeartbeatOverload: vi.fn(actual.handleHeartbeatOverload),
  };
});

import {
  getCapacityCounters,
  recordReclaimRequest,
  recordOverloadHeartbeat,
  recordOverloadOutcome,
  resetCapacityStats,
  logCapacityHeartbeat,
} from '../../../services/capacity-stats.service.js';
import {
  handleHeartbeatOverload,
  reclaimIdleSessionForCapacity,
  resetReclaimState,
} from '../../../services/session-reclaim.service.js';
import { ConnectionMessageHandler } from '../../../services/machine-grpc/connection-message-handler.js';

const NOW = new Date('2026-12-06T00:00:00.000Z').getTime();

describe('capacity-stats 计数', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCapacityStats();
  });

  it('CS-01: 没记录过的机器全是 0，返回的是副本', () => {
    const counters = getCapacityCounters('m-unknown');
    expect(counters).toEqual({
      reclaimRequests: 0,
      reclaimReclaimed: 0,
      overloadHeartbeats: 0,
      overloadFallbacks: 0,
      overloadRejects: 0,
    });
    counters.reclaimRequests = 99;
    expect(getCapacityCounters('m-unknown').reclaimRequests).toBe(0);
  });

  it('CS-02: 各类计数按机器累计、互不串', () => {
    recordReclaimRequest('m-1', 1);
    recordReclaimRequest('m-1', 0);
    recordReclaimRequest('m-1', 2);
    recordOverloadHeartbeat('m-1');
    recordOverloadHeartbeat('m-1');
    recordOverloadHeartbeat('m-1');
    recordOverloadOutcome(['m-1', 'm-2'], 'fallback');
    recordOverloadOutcome(['m-1'], 'reject');

    expect(getCapacityCounters('m-1')).toEqual({
      reclaimRequests: 3,
      reclaimReclaimed: 3,
      overloadHeartbeats: 3,
      overloadFallbacks: 1,
      overloadRejects: 1,
    });
    expect(getCapacityCounters('m-2')).toMatchObject({ overloadFallbacks: 1, overloadRejects: 0, reclaimRequests: 0 });
  });

  it('CS-03: 重启（reset）后归零——计数只在进程内', () => {
    recordOverloadHeartbeat('m-1');
    resetCapacityStats();
    expect(getCapacityCounters('m-1').overloadHeartbeats).toBe(0);
  });
});

describe('logCapacityHeartbeat 汇总日志', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCapacityStats();
  });

  it('CS-04: 一行 INFO 带齐机器名、会话 x/y、过载、最久空闲、各类累计', () => {
    recordReclaimRequest('m-1', 1);
    recordReclaimRequest('m-1', 0);
    recordReclaimRequest('m-1', 2);
    recordOverloadHeartbeat('m-1');
    recordOverloadOutcome(['m-1'], 'fallback');
    recordOverloadOutcome(['m-1'], 'reject');

    const line = logCapacityHeartbeat({
      machineId: 'm-1',
      machineName: 'node-a',
      activeSessions: 2,
      maxSessions: 10,
      overloaded: false,
      maxIdleMs: 812_400,
    });

    expect(mockLogger.info).toHaveBeenCalledTimes(1);
    expect(mockLogger.info).toHaveBeenCalledWith(line);
    expect(line).toBe(
      '容量心跳 (node-a, 会话 2/10, 过载 false, 最久空闲 812s, 回收请求 累计 3/实际回收 3, 过载心跳 1, 全部过载回退 1/拒绝 1)'
    );
  });

  it('CS-05: 过载时带原因；没有会话时最久空闲显示 -；没有机器名用 id', () => {
    const line = logCapacityHeartbeat({
      machineId: 'm-2',
      activeSessions: 0,
      maxSessions: 10,
      overloaded: true,
      overloadReason: 'cpu 96%',
    });

    expect(line).toBe(
      '容量心跳 (m-2, 会话 0/10, 过载 true (cpu 96%), 最久空闲 -, 回收请求 累计 0/实际回收 0, 过载心跳 0, 全部过载回退 0/拒绝 0)'
    );
    expect(mockLogger.debug).not.toHaveBeenCalled();
  });
});

describe('计数的事件来源', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCapacityStats();
    resetReclaimState();
  });

  it('CS-06: 持续过载：每条过载心跳计 1 次过载心跳，第 2 条起每次回收请求计 1、实际回收按个数累加', async () => {
    const overloaded = { cpu_usage: 96, memory_usage: 40 };
    mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ['s-1'], skipped: 0 });

    await handleHeartbeatOverload('m-1', overloaded);
    expect(getCapacityCounters('m-1')).toMatchObject({ overloadHeartbeats: 1, reclaimRequests: 0 });

    await handleHeartbeatOverload('m-1', overloaded);
    expect(getCapacityCounters('m-1')).toMatchObject({
      overloadHeartbeats: 2,
      reclaimRequests: 1,
      reclaimReclaimed: 1,
    });

    // 指标回落：过载心跳不增
    await handleHeartbeatOverload('m-1', { cpu_usage: 10, memory_usage: 20 });
    expect(getCapacityCounters('m-1').overloadHeartbeats).toBe(2);
  });

  it('CS-07: 回收请求失败（旧机器端）也算一次请求、实际回收不计', async () => {
    mockReclaimIdleSessions.mockRejectedValue(new Error('12 UNIMPLEMENTED: unknown service'));

    await handleHeartbeatOverload('m-1', { cpu_usage: 96, memory_usage: 40 });
    await handleHeartbeatOverload('m-1', { cpu_usage: 96, memory_usage: 40 });

    expect(getCapacityCounters('m-1')).toMatchObject({ reclaimRequests: 1, reclaimReclaimed: 0 });
  });

  it('CS-08: 并发槽全满时回收（分配路径）同样计数', async () => {
    const { MachineModel } = await import('../../../models/machine.model.js');
    vi.mocked(MachineModel.findById).mockResolvedValue(null);
    vi.spyOn(MachineModel, 'findFullMachineIds').mockResolvedValue(['m-full']);
    mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ['s-1', 's-2'], skipped: 1 });

    await reclaimIdleSessionForCapacity();

    expect(getCapacityCounters('m-full')).toMatchObject({ reclaimRequests: 1, reclaimReclaimed: 2 });
  });

  describe('分配时所有候选机器都过载', () => {
    const options = { cpuThreshold: 85, memoryThreshold: 90, now: NOW, maxMetricAgeMs: 90000 };

    beforeAll(async () => {
      await initDatabase();
    });

    beforeEach(async () => {
      await clearAllTables();
      const { getLastHeartbeatAt } = await import('../../../services/machine-heartbeat-tracker.service.js');
      vi.mocked(getLastHeartbeatAt).mockReturnValue(NOW);
      const { connectionManager } = await import('../../../services/machine-grpc/index.js');
      vi.mocked(connectionManager.getAllConnectedMachines).mockReturnValue(['m-1', 'm-2']);
      for (const id of ['m-1', 'm-2']) {
        await MachineModel.register({
          id,
          hostname: `host-${id}`,
          ip: '127.0.0.1',
          instanceCount: 0,
          maxInstances: 10,
        });
        await db('machines').where({ id }).update({ cpu_usage: 96, memory_usage: 40 });
      }
      resetCapacityStats();
    });

    it('CS-09: 开关开 → 拒绝，每台过载候选各记一次「拒绝」', async () => {
      await expect(MachineModel.findAvailable(options)).rejects.toThrow(AllMachinesOverloadedError);

      expect(getCapacityCounters('m-1')).toMatchObject({ overloadRejects: 1, overloadFallbacks: 0 });
      expect(getCapacityCounters('m-2')).toMatchObject({ overloadRejects: 1, overloadFallbacks: 0 });
    });

    it('CS-10: 开关关 → 回退成按实例数分配，每台过载候选各记一次「回退」', async () => {
      const machine = await MachineModel.findAvailable({ ...options, rejectWhenOverloaded: false });

      expect(machine?.id).toBe('m-1');
      expect(getCapacityCounters('m-1')).toMatchObject({ overloadFallbacks: 1, overloadRejects: 0 });
      expect(getCapacityCounters('m-2')).toMatchObject({ overloadFallbacks: 1, overloadRejects: 0 });
    });
  });
});

describe('ConnectionMessageHandler.handleHeartbeat 末尾输出汇总日志', () => {
  const mockMachineFindById = vi.hoisted(() => vi.fn());

  beforeEach(async () => {
    vi.clearAllMocks();
    resetCapacityStats();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    // 「连续过载」是模块级状态，前面用例留下的计数不能带进来
    resetReclaimState();
    mockMachineFindById.mockReset();
    mockMachineFindById.mockResolvedValue({
      id: 'm-1',
      hostname: 'node-a',
      ip: '127.0.0.1',
      grpcPort: 50052,
      proxyPort: 8080,
      maxInstances: 10,
      instanceCount: 0,
    });
    const { MachineModel } = await import('../../../models/machine.model.js');
    vi.mocked(MachineModel.findById).mockImplementation(mockMachineFindById);
    vi.mocked(MachineModel.syncInstanceCount).mockResolvedValue(false);
    mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: [], skipped: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function heartbeat(overrides: Partial<Heartbeat> = {}): Heartbeat {
    return {
      timestamp: NOW,
      cpu_usage: 10,
      memory_usage: 20,
      disk_usage: 50,
      active_sessions: 2,
      active_session_ids: ['s-idle', 's-busy'],
      session_last_activity_ms: [NOW - 812_400, NOW - 2_000],
      ...overrides,
    };
  }

  function summaryLines(): string[] {
    return mockLogger.info.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('容量心跳'));
  }

  it('CS-11: 每条心跳打一条 INFO，字段取自心跳、阈值判断和计数器', async () => {
    const handler = new ConnectionMessageHandler({} as never);
    // 第一条过载心跳不回收，第二条回收 1 个
    await handler.handle('m-1', { heartbeat: heartbeat({ cpu_usage: 96, memory_usage: 40 }) });
    await handler.handle('m-1', { heartbeat: heartbeat({ cpu_usage: 96, memory_usage: 40 }) });

    const lines = summaryLines();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      '容量心跳 (node-a, 会话 2/10, 过载 true (cpu 96%), 最久空闲 812s, 回收请求 累计 0/实际回收 0, 过载心跳 1, 全部过载回退 0/拒绝 0)'
    );
    expect(lines[1]).toContain('回收请求 累计 1/实际回收 0, 过载心跳 2');
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('CS-12: 旧机器端（没有 session_last_activity_ms）：不报错，最久空闲显示 -', async () => {
    const handler = new ConnectionMessageHandler({} as never);
    const legacy = heartbeat();
    delete legacy.session_last_activity_ms;
    await handler.handle('m-1', { heartbeat: legacy });

    expect(summaryLines()).toEqual([
      '容量心跳 (node-a, 会话 2/10, 过载 false, 最久空闲 -, 回收请求 累计 0/实际回收 0, 过载心跳 0, 全部过载回退 0/拒绝 0)',
    ]);
    expect(mockLogger.error).not.toHaveBeenCalled();
    const { SessionModel } = await import('../../../models/session/index.js');
    expect(SessionModel.findLastActivityByIds).not.toHaveBeenCalled();
  });

  it('CS-13: 心跳里带活动时间时经 handler 落库（调 model 的查询 + 批量写）', async () => {
    const { SessionModel } = await import('../../../models/session/index.js');
    vi.mocked(SessionModel.findLastActivityByIds).mockResolvedValueOnce([
      { id: 's-idle', status: 'connected', last_activity: null },
      { id: 's-busy', status: 'connected', last_activity: new Date(NOW - 30_000) },
    ]);
    vi.mocked(SessionModel.touchLastActivity).mockResolvedValueOnce(1);

    const handler = new ConnectionMessageHandler({} as never);
    await handler.handle('m-1', { heartbeat: heartbeat() });

    expect(SessionModel.findLastActivityByIds).toHaveBeenCalledWith(['s-idle', 's-busy']);
    expect(SessionModel.touchLastActivity).toHaveBeenCalledWith([
      { id: 's-idle', last_activity: new Date(NOW - 812_400) },
    ]);
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('CS-14: 落库出错不影响心跳其余处理，汇总日志照打', async () => {
    const { SessionModel } = await import('../../../models/session/index.js');
    vi.mocked(SessionModel.findLastActivityByIds).mockRejectedValueOnce(new Error('db gone'));
    const { MachineModel } = await import('../../../models/machine.model.js');

    const handler = new ConnectionMessageHandler({} as never);
    await handler.handle('m-1', { heartbeat: heartbeat() });

    expect(MachineModel.update).toHaveBeenCalled();
    expect(MachineModel.syncInstanceCount).toHaveBeenCalledWith('m-1', 2);
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('心跳更新会话最后活动时间失败'),
      expect.anything()
    );
    expect(summaryLines()).toHaveLength(1);
  });

  it('CS-16: 阈值判断自己出错时汇总日志写 unknown，不冒充 false，也仍然输出', async () => {
    const reclaim = await import('../../../services/session-reclaim.service.js');
    vi.mocked(reclaim.handleHeartbeatOverload).mockRejectedValueOnce(new Error('boom'));

    const handler = new ConnectionMessageHandler({} as never);
    await handler.handle('m-1', { heartbeat: heartbeat({ cpu_usage: 96, memory_usage: 40 }) });

    expect(summaryLines()[0]).toContain('过载 unknown, 最久空闲 812s');
  });

  describe('宿主机全局 CPU（issue #119）：只降权、进内存态、进汇总日志，不参与过载判定', () => {
    it('CS-17: 心跳带 host_cpu_usage：写进内存态，汇总日志带上；自身不忙就不算过载', async () => {
      const { memoryStore } = await import('../../../services/memory-store.service.js');
      const handler = new ConnectionMessageHandler({} as never);

      await handler.handle('m-1', { heartbeat: heartbeat({ host_cpu_usage: 97 }) });

      expect(vi.mocked(memoryStore.touchMachineHeartbeat)).toHaveBeenCalledWith(
        'm-1',
        expect.objectContaining({ cpu_usage: 10, memory_usage: 20, host_cpu_usage: 97 })
      );
      expect(vi.mocked(memoryStore.updateMachineStatus)).toHaveBeenCalledWith(
        expect.objectContaining({ machine_id: 'm-1', cpu_usage: 10, memory_usage: 20, host_cpu_usage: 97 })
      );
      expect(summaryLines()[0]).toBe(
        '容量心跳 (node-a, 会话 2/10, 过载 false, 宿主机 CPU 97%, 最久空闲 812s, 回收请求 累计 0/实际回收 0, 过载心跳 0, 全部过载回退 0/拒绝 0)'
      );
      expect(getCapacityCounters('m-1').overloadHeartbeats).toBe(0);
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('CS-18: 旧机器端（没发 host_cpu_usage，线上是默认值 0）：按未知处理，不写内存态、日志里不打', async () => {
      const { memoryStore } = await import('../../../services/memory-store.service.js');
      const handler = new ConnectionMessageHandler({} as never);

      await handler.handle('m-1', { heartbeat: heartbeat({ host_cpu_usage: 0 }) });
      await handler.handle('m-1', { heartbeat: heartbeat() });

      for (const call of vi.mocked(memoryStore.touchMachineHeartbeat).mock.calls) {
        expect(call[1]).not.toHaveProperty('host_cpu_usage');
      }
      for (const call of vi.mocked(memoryStore.updateMachineStatus).mock.calls) {
        expect(call[0]).not.toHaveProperty('host_cpu_usage');
      }
      expect(summaryLines()).toHaveLength(2);
      for (const line of summaryLines()) {
        expect(line).not.toContain('宿主机 CPU');
      }
    });

    it('CS-19: 自身过载时照样判过载，即使宿主机很空闲', async () => {
      const handler = new ConnectionMessageHandler({} as never);

      await handler.handle('m-1', { heartbeat: heartbeat({ cpu_usage: 96, memory_usage: 40, host_cpu_usage: 3 }) });

      expect(summaryLines()[0]).toContain('过载 true (cpu 96%), 宿主机 CPU 3%');
    });
  });

  it('CS-15: 库里查不到机器时，并发槽上限退回内存态，没有内存态就用上报值', async () => {
    const { memoryStore } = await import('../../../services/memory-store.service.js');
    mockMachineFindById.mockResolvedValue(null);
    vi.mocked(memoryStore.getMachine).mockReturnValue({ max_sessions: 8 } as never);

    const handler = new ConnectionMessageHandler({} as never);
    await handler.handle('m-1', { heartbeat: heartbeat() });

    expect(summaryLines()[0]).toContain('会话 2/8, ');
    expect(summaryLines()[0]).toContain('容量心跳 (m-1, ');
  });
});
