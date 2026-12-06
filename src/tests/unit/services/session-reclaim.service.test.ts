/**
 * SessionReclaimService 单元测试（issue #100：资源紧张时提前回收空闲会话）
 * 回收 RPC、会话查询、结算全部 mock，只验证管理端「什么时候回收、回收后怎么结算」
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const {
  mockReclaimIdleSessions,
  mockFindById,
  mockSettleExpiredSession,
  mockFindFullMachineIds,
  mockGetTrippedMachineIds,
  mockEnv,
} = vi.hoisted(() => ({
  mockReclaimIdleSessions: vi.fn(),
  mockFindById: vi.fn(),
  mockSettleExpiredSession: vi.fn(),
  mockFindFullMachineIds: vi.fn(),
  mockGetTrippedMachineIds: vi.fn(() => []),
  /** 测试里直接改它来切换开关 */
  mockEnv: {
    SESSION_IDLE_RECLAIM_MIN_MS: 300000,
    MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: 'true',
    MACHINE_CPU_OVERLOAD_THRESHOLD: 85,
    MACHINE_MEMORY_OVERLOAD_THRESHOLD: 90,
  },
}));

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: { reclaimIdleSessions: mockReclaimIdleSessions },
}));

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: { findById: mockFindById },
}));

vi.mock('../../../models/machine.model.js', async (importOriginal) => {
  // describeMetricOverload 用真实实现（纯函数）；只换掉查库的 findFullMachineIds
  const actual = await importOriginal<typeof import('../../../models/machine.model.js')>();
  return { ...actual, MachineModel: { findFullMachineIds: mockFindFullMachineIds } };
});

vi.mock('../../../services/session-timeout.service.js', () => ({
  settleExpiredSession: mockSettleExpiredSession,
}));

vi.mock('../../../services/machine-circuit-breaker.service.js', () => ({
  machineBreaker: { getTrippedMachineIds: mockGetTrippedMachineIds },
}));

vi.mock('../../../config/env.js', () => ({
  env: mockEnv,
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { env } from '../../../config/env.js';
import type * as ReclaimModule from '../../../services/session-reclaim.service.js';

describe('session-reclaim.service', () => {
  let mod: typeof ReclaimModule;

  const session = (id: string) => ({ id, user_id: 7, machine_id: 'machine-1' });

  beforeEach(async () => {
    vi.clearAllMocks();
    mockEnv.SESSION_IDLE_RECLAIM_MIN_MS = 300000;
    mockEnv.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE = 'true';
    mockGetTrippedMachineIds.mockReturnValue([]);
    mockFindById.mockImplementation(async (id: string) => session(id));
    mockSettleExpiredSession.mockResolvedValue(true);

    mod = await import('../../../services/session-reclaim.service.js');
    mod.resetReclaimState();
  });

  describe('reclaimIdleSessionsOnMachine', () => {
    it('SR-01: 经 connectionManager 调 RPC，阈值取 env、maxCount 原样传；回收到的会话按 resource_pressure 结算且不通知机器', async () => {
      mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ['s-a', 's-b'], skipped: 3 });

      const result = await mod.reclaimIdleSessionsOnMachine('machine-1', { maxCount: 2, trigger: 'overload' });

      expect(result).toEqual({ machineId: 'machine-1', reclaimedSessionIds: ['s-a', 's-b'], skipped: 3 });
      expect(mockReclaimIdleSessions).toHaveBeenCalledWith('machine-1', { minIdleMs: 300000, maxCount: 2 });
      expect(mockSettleExpiredSession).toHaveBeenCalledTimes(2);
      expect(mockSettleExpiredSession).toHaveBeenNthCalledWith(1, session('s-a'), {
        notifyMachine: false,
        reason: 'resource_pressure',
      });
      expect(mockSettleExpiredSession).toHaveBeenNthCalledWith(2, session('s-b'), {
        notifyMachine: false,
        reason: 'resource_pressure',
      });
    });

    it('SR-02: overrides.minIdleMs 覆盖 env 阈值', async () => {
      mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: [], skipped: 0 });

      await mod.reclaimIdleSessionsOnMachine('machine-1', { maxCount: 1, trigger: 'capacity' }, { minIdleMs: 1000 });

      expect(mockReclaimIdleSessions).toHaveBeenCalledWith('machine-1', { minIdleMs: 1000, maxCount: 1 });
    });

    it('SR-03: 旧机器端回 UNIMPLEMENTED → 空结果、不结算、不抛', async () => {
      const unimplemented = Object.assign(new Error('unknown service ReclaimIdleSessions'), { code: 12 });
      mockReclaimIdleSessions.mockRejectedValue(unimplemented);

      const result = await mod.reclaimIdleSessionsOnMachine('machine-1', { maxCount: 1, trigger: 'capacity' });

      expect(result).toEqual({ machineId: 'machine-1', reclaimedSessionIds: [], skipped: 0 });
      expect(mockSettleExpiredSession).not.toHaveBeenCalled();
    });

    it('SR-04: 机器未连接 / 超时等其它错误同样返回空结果且不抛', async () => {
      mockReclaimIdleSessions.mockRejectedValueOnce(new Error('机器未连接: machine-1'));
      mockReclaimIdleSessions.mockRejectedValueOnce(new Error('gRPC call timeout: ReclaimIdleSessions machine-1'));

      await expect(
        mod.reclaimIdleSessionsOnMachine('machine-1', { maxCount: 1, trigger: 'overload' })
      ).resolves.toEqual({ machineId: 'machine-1', reclaimedSessionIds: [], skipped: 0 });
      await expect(
        mod.reclaimIdleSessionsOnMachine('machine-1', { maxCount: 1, trigger: 'overload' })
      ).resolves.toEqual({ machineId: 'machine-1', reclaimedSessionIds: [], skipped: 0 });
      const { logger } = await import('@shared/utils/logger.js');
      expect(vi.mocked(logger.warn)).toHaveBeenCalled();
    });

    it('SR-05: 查不到会话行只记日志，不结算其它步骤照常', async () => {
      mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ['s-gone', 's-ok'], skipped: 0 });
      mockFindById.mockImplementation(async (id: string) => (id === 's-gone' ? null : session(id)));

      const result = await mod.reclaimIdleSessionsOnMachine('machine-1', { maxCount: 2, trigger: 'capacity' });

      expect(result.reclaimedSessionIds).toEqual(['s-gone', 's-ok']);
      expect(mockSettleExpiredSession).toHaveBeenCalledTimes(1);
      expect(mockSettleExpiredSession).toHaveBeenCalledWith(session('s-ok'), expect.anything());
      const { logger } = await import('@shared/utils/logger.js');
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('s-gone'));
    });

    it('SR-06: 单个会话结算失败不影响其它会话，也不向外抛', async () => {
      mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ['s-bad', 's-good'], skipped: 0 });
      mockSettleExpiredSession.mockImplementation(async (s: { id: string }) => {
        if (s.id === 's-bad') throw new Error('db down');
        return true;
      });

      const result = await mod.reclaimIdleSessionsOnMachine('machine-1', { maxCount: 2, trigger: 'overload' });

      expect(result.reclaimedSessionIds).toEqual(['s-bad', 's-good']);
      expect(mockSettleExpiredSession).toHaveBeenCalledTimes(2);
    });

    it('SR-07: 机器一个都没回收时只打 info 日志（触发原因 / 机器 / 跳过数），不结算、不打 warn', async () => {
      mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: [], skipped: 4 });
      const { logger } = await import('@shared/utils/logger.js');

      await mod.reclaimIdleSessionsOnMachine('machine-1', { maxCount: 1, trigger: 'capacity' });

      expect(mockSettleExpiredSession).not.toHaveBeenCalled();
      // 机器持续过载时每条心跳都会走到这里，没有可回收的不是异常，不能刷 warn
      expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();
      expect(vi.mocked(logger.info)).toHaveBeenCalledWith(expect.stringContaining('并发槽已满'));
      expect(vi.mocked(logger.info)).toHaveBeenCalledWith(expect.stringContaining('machine-1'));
      expect(vi.mocked(logger.info)).toHaveBeenCalledWith(expect.stringContaining('跳过 4 个'));
    });

    it('SR-08: 回收到会话时打一条 warn，带触发原因、机器、会话列表', async () => {
      mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ['s-a'], skipped: 0 });
      const { logger } = await import('@shared/utils/logger.js');

      await mod.reclaimIdleSessionsOnMachine('machine-1', { maxCount: 1, trigger: 'overload' });

      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('机器持续过载'));
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('machine-1'));
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('s-a'));
    });
  });

  describe('reclaimIdleSessionForCapacity（并发槽全满）', () => {
    it('SC-01: 在已满的机器上逐台尝试回收 1 个，第一台成功就停，返回回收到的会话 id', async () => {
      mockFindFullMachineIds.mockResolvedValue(['machine-1', 'machine-2', 'machine-3']);
      mockReclaimIdleSessions.mockImplementation(async (machineId: string) => ({
        reclaimed_session_ids: machineId === 'machine-2' ? ['s-on-2'] : [],
        skipped: 0,
      }));

      const reclaimed = await mod.reclaimIdleSessionForCapacity();

      expect(reclaimed).toEqual(['s-on-2']);
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(2);
      expect(mockReclaimIdleSessions).toHaveBeenCalledWith('machine-1', { minIdleMs: 300000, maxCount: 1 });
      expect(mockReclaimIdleSessions).toHaveBeenCalledWith('machine-2', { minIdleMs: 300000, maxCount: 1 });
      expect(mockSettleExpiredSession).toHaveBeenCalledWith(session('s-on-2'), expect.anything());
    });

    it('SC-02: 跳过正在熔断冷却中的机器（冷却中的机器反正启动不了）', async () => {
      mockFindFullMachineIds.mockResolvedValue(['machine-1', 'machine-2']);
      mockGetTrippedMachineIds.mockReturnValue(['machine-1']);
      mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ['s-on-2'], skipped: 0 });

      const reclaimed = await mod.reclaimIdleSessionForCapacity();

      expect(reclaimed).toEqual(['s-on-2']);
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(1);
      expect(mockReclaimIdleSessions).toHaveBeenCalledWith('machine-2', expect.anything());
    });

    it('SC-03: 所有机器都没有可回收的空闲会话 → 空数组', async () => {
      mockFindFullMachineIds.mockResolvedValue(['machine-1', 'machine-2']);
      mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: [], skipped: 2 });

      expect(await mod.reclaimIdleSessionForCapacity()).toEqual([]);
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(2);
    });

    it('SC-04: 没有满员机器 → 空数组，不发 RPC', async () => {
      mockFindFullMachineIds.mockResolvedValue([]);

      expect(await mod.reclaimIdleSessionForCapacity()).toEqual([]);
      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();
    });

    it('SC-05: 所有满员机器都在熔断冷却 → 空数组，不发 RPC', async () => {
      mockFindFullMachineIds.mockResolvedValue(['machine-1']);
      mockGetTrippedMachineIds.mockReturnValue(['machine-1']);

      expect(await mod.reclaimIdleSessionForCapacity()).toEqual([]);
      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();
    });

    it('SC-06: RPC 全部出错（旧机器端）→ 空数组且不抛', async () => {
      mockFindFullMachineIds.mockResolvedValue(['machine-1']);
      mockReclaimIdleSessions.mockRejectedValue(new Error('UNIMPLEMENTED'));

      await expect(mod.reclaimIdleSessionForCapacity()).resolves.toEqual([]);
    });

    it('SC-07: 开关 MACHINE_RECLAIM_IDLE_UNDER_PRESSURE=false 时直接返回空，不查库不发 RPC', async () => {
      mockEnv.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE = 'false';
      mockFindFullMachineIds.mockResolvedValue(['machine-1']);

      expect(await mod.reclaimIdleSessionForCapacity()).toEqual([]);
      expect(mockFindFullMachineIds).not.toHaveBeenCalled();
      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();
    });
  });

  describe('handleHeartbeatOverload（机器持续过载）', () => {
    const overloaded = { cpu_usage: 96, memory_usage: 40 };
    const healthy = { cpu_usage: 30, memory_usage: 50 };

    function mockReclaim(ids: string[]) {
      mockReclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ids, skipped: 0 });
    }

    it('SH-01: 第 1 条过载心跳不回收，第 2 条才回收 1 个', async () => {
      mockReclaim(['s-oldest']);

      await mod.handleHeartbeatOverload('machine-1', overloaded);
      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();

      await mod.handleHeartbeatOverload('machine-1', overloaded);
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(1);
      expect(mockReclaimIdleSessions).toHaveBeenCalledWith('machine-1', { minIdleMs: 300000, maxCount: 1 });
      expect(mockSettleExpiredSession).toHaveBeenCalledWith(session('s-oldest'), {
        notifyMachine: false,
        reason: 'resource_pressure',
      });
    });

    it('SH-02: 之后只要还过载，每条心跳回收 1 个', async () => {
      mockReclaim([]);

      await mod.handleHeartbeatOverload('machine-1', overloaded);
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      await mod.handleHeartbeatOverload('machine-1', overloaded);

      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(3);
    });

    it('SH-03: 指标回落（不再过载）时连续计数清零，下一次要重新数满 2 条', async () => {
      mockReclaim([]);

      await mod.handleHeartbeatOverload('machine-1', overloaded);
      await mod.handleHeartbeatOverload('machine-1', healthy);
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();

      await mod.handleHeartbeatOverload('machine-1', overloaded);
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(1);
    });

    it('SH-08: 机器自身不忙、只是宿主机全局 CPU 很高（host_cpu_usage）：不算过载，不回收（issue #119）', async () => {
      mockReclaim([]);
      const busyHost = { cpu_usage: 10, memory_usage: 20, host_cpu_usage: 99 };

      for (let i = 0; i < 4; i += 1) {
        const result = await mod.handleHeartbeatOverload('machine-1', busyHost);
        expect(result).toEqual({ overloaded: false, reason: '' });
      }

      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();
      const { getCapacityCounters, resetCapacityStats } = await import('../../../services/capacity-stats.service.js');
      resetCapacityStats();
      await mod.handleHeartbeatOverload('machine-1', busyHost);
      expect(getCapacityCounters('machine-1').overloadHeartbeats).toBe(0);
    });

    it('SH-04: 多台机器各自计数，互不影响', async () => {
      mockReclaim([]);

      await mod.handleHeartbeatOverload('machine-1', overloaded);
      await mod.handleHeartbeatOverload('machine-2', overloaded);

      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();
    });

    it('SH-05: 同一台机器上一次回收还没结束时跳过本条心跳，不并发回收', async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockReclaimIdleSessions.mockImplementation(async () => {
        await gate;
        return { reclaimed_session_ids: [], skipped: 0 };
      });

      await mod.handleHeartbeatOverload('machine-1', overloaded);
      const first = mod.handleHeartbeatOverload('machine-1', overloaded);
      const second = mod.handleHeartbeatOverload('machine-1', overloaded);
      const third = mod.handleHeartbeatOverload('machine-1', overloaded);

      // 等微任务队列跑完，确认第二条 / 第三条没有发出 RPC
      await new Promise((resolve) => setImmediate(resolve));
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(1);

      release();
      await Promise.all([first, second, third]);
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(1);

      // 上一次结束后，下一条心跳可以继续回收
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(2);
    });

    it('SH-06: 刚好等于阈值不算过载（计数清零）', async () => {
      mockReclaim([]);

      await mod.handleHeartbeatOverload('machine-1', { cpu_usage: 85, memory_usage: 90 });
      await mod.handleHeartbeatOverload('machine-1', { cpu_usage: 85, memory_usage: 90 });
      await mod.handleHeartbeatOverload('machine-1', { cpu_usage: 85, memory_usage: 90 });

      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();
    });

    it('SH-07: RPC 出错不抛，之后的过载心跳继续尝试', async () => {
      mockReclaimIdleSessions.mockRejectedValue(new Error('gRPC call timeout'));
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      await expect(mod.handleHeartbeatOverload('machine-1', overloaded)).resolves.toEqual({
        overloaded: true,
        reason: 'cpu 96%',
      });

      mockReclaim([]);
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(2);
    });

    it('SH-08: 开关 MACHINE_RECLAIM_IDLE_UNDER_PRESSURE=false 时不回收，计数清零', async () => {
      mockReclaim([]);
      await mod.handleHeartbeatOverload('machine-1', overloaded);

      mockEnv.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE = 'false';
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();

      // 关闭期间计数被清掉：重新打开后仍要数满 2 条
      mockEnv.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE = 'true';
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      expect(mockReclaimIdleSessions).not.toHaveBeenCalled();
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      expect(mockReclaimIdleSessions).toHaveBeenCalledTimes(1);
    });

    it('SH-09: env 阈值可被 overrides.minIdleMs 覆盖', async () => {
      mockReclaim([]);
      await mod.handleHeartbeatOverload('machine-1', overloaded);
      await mod.handleHeartbeatOverload('machine-1', overloaded, { minIdleMs: 60000 });

      expect(mockReclaimIdleSessions).toHaveBeenCalledWith('machine-1', { minIdleMs: 60000, maxCount: 1 });
    });
  });

  it('env mock 是真实 env 对象的替身（防止上面切换开关的断言落空）', () => {
    expect(env).toBe(mockEnv);
    expect(env.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE).toBe('true');
  });
});
