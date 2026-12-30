/**
 * 定时闲置回收单元测试（runIdleReclaimSweep / startPeriodicIdleReclaim）
 *
 * 测试文件: tests/unit/services/session-reclaim.test.ts
 *
 * 基于代码位置: src/services/session-reclaim.service.ts
 *
 * 背景: 忘记 release 的会话只靠「并发槽满 / 过载心跳」两个按需触发回收不了——
 * 闲置浏览器不耗 CPU，纯内存堆积够不着触发条件（2026-12-30 jkj 事故）。
 * 定时扫描是对所有已连接机器周期性执行 ReclaimIdleSessions RPC 的第三个触发器。
 *
 * 测试覆盖:
 * - 扫描遍历所有已连接机器，阈值取 IDLE_RECLAIM_SWEEP_MIN_MS、上限取单机常量
 * - 回收到的会话按过期结算（notifyMachine: false, reason: resource_pressure）
 * - overrides 覆盖阈值（sweep 自己传阈值也走同一口子）
 * - 没扫到东西时静默（不打日志）
 * - 单台机器 RPC 出错不影响其它机器
 * - 与过载路径共用 in-flight 守卫：正在回收的机器本轮跳过
 * - 启动 / 停止：开关关闭不启动，启动后按间隔触发，stop 后不再触发
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---- 打桩：session-reclaim.service 的全部模块级依赖和动态 import 都要 mock 掉 ----

const mocks = vi.hoisted(() => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  getAllConnectedMachines: vi.fn<() => string[]>(),
  reclaimIdleSessions: vi.fn<
    (
      machineId: string,
      params: { minIdleMs: number; maxCount: number }
    ) => Promise<{
      reclaimed_session_ids: string[];
      skipped: number;
    }>
  >(),
  findById: vi.fn(),
  settleExpiredSession: vi.fn(),
  recordReclaimRequest: vi.fn(),
  recordOverloadHeartbeat: vi.fn(),
}));

// env 用可变对象：测试按调用时读取的口径改字段
const envMock = vi.hoisted(() => {
  return {
    MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: 'true',
    SESSION_IDLE_RECLAIM_MIN_MS: 300000,
    IDLE_RECLAIM_SWEEP_ENABLED: 'true',
    IDLE_RECLAIM_SWEEP_INTERVAL_MS: 60000,
    IDLE_RECLAIM_SWEEP_MIN_MS: 1200000,
  } as Record<string, unknown>;
});

vi.mock('@shared/utils/logger.js', () => ({ logger: mocks.logger }));
vi.mock('../../../src/config/env.js', () => ({ env: envMock }));
vi.mock('../../../src/models/machine.model.js', () => ({
  MachineModel: { findFullMachineIds: vi.fn() },
  describeMetricOverload: vi.fn(() => ''),
}));
vi.mock('../../../src/services/machine-circuit-breaker.service.js', () => ({
  machineBreaker: { getTrippedMachineIds: vi.fn(() => []) },
}));
vi.mock('../../../src/services/capacity-stats.service.js', () => ({
  recordReclaimRequest: mocks.recordReclaimRequest,
  recordOverloadHeartbeat: mocks.recordOverloadHeartbeat,
}));
vi.mock('../../../src/services/machine-grpc/index.js', () => ({
  connectionManager: {
    getAllConnectedMachines: mocks.getAllConnectedMachines,
    reclaimIdleSessions: mocks.reclaimIdleSessions,
  },
}));
vi.mock('../../../src/models/session/index.js', () => ({
  SessionModel: { findById: mocks.findById },
}));
vi.mock('../../../src/services/session-timeout.service.js', () => ({
  settleExpiredSession: mocks.settleExpiredSession,
}));

import {
  runIdleReclaimSweep,
  startPeriodicIdleReclaim,
  stopPeriodicIdleReclaim,
  resetReclaimState,
  IDLE_RECLAIM_SWEEP_MAX_PER_MACHINE,
} from '../../../src/services/session-reclaim.service.js';

const DEFAULTS = {
  IDLE_RECLAIM_SWEEP_ENABLED: 'true',
  IDLE_RECLAIM_SWEEP_INTERVAL_MS: 60000,
  IDLE_RECLAIM_SWEEP_MIN_MS: 1200000,
};

describe('session-reclaim - 定时闲置回收', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(envMock, DEFAULTS);
    mocks.getAllConnectedMachines.mockReturnValue([]);
    mocks.reclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: [], skipped: 0 });
  });

  afterEach(() => {
    resetReclaimState();
    stopPeriodicIdleReclaim();
    vi.useRealTimers();
  });

  describe('runIdleReclaimSweep - 一轮扫描', () => {
    it('遍历所有已连接机器，阈值取 IDLE_RECLAIM_SWEEP_MIN_MS，上限取单机常量', async () => {
      mocks.getAllConnectedMachines.mockReturnValue(['m1', 'm2']);

      await runIdleReclaimSweep();

      expect(mocks.reclaimIdleSessions).toHaveBeenCalledTimes(2);
      expect(mocks.reclaimIdleSessions).toHaveBeenCalledWith('m1', {
        minIdleMs: 1200000,
        maxCount: IDLE_RECLAIM_SWEEP_MAX_PER_MACHINE,
      });
      expect(mocks.reclaimIdleSessions).toHaveBeenCalledWith('m2', {
        minIdleMs: 1200000,
        maxCount: IDLE_RECLAIM_SWEEP_MAX_PER_MACHINE,
      });
    });

    it('调用方传 overrides 时覆盖默认阈值', async () => {
      mocks.getAllConnectedMachines.mockReturnValue(['m1']);

      await runIdleReclaimSweep({ minIdleMs: 5000 });

      expect(mocks.reclaimIdleSessions).toHaveBeenCalledWith('m1', {
        minIdleMs: 5000,
        maxCount: IDLE_RECLAIM_SWEEP_MAX_PER_MACHINE,
      });
    });

    it('回收到的会话按过期结算，不通知机器再关一次', async () => {
      mocks.getAllConnectedMachines.mockReturnValue(['m1']);
      mocks.reclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ['s1', 's2'], skipped: 1 });
      mocks.findById.mockImplementation(async (id: string) => ({
        id,
        user_id: 7,
        machine_id: 'm1',
      }));

      const results = await runIdleReclaimSweep();

      expect(results).toHaveLength(1);
      expect(results[0]).toEqual({ machineId: 'm1', reclaimedSessionIds: ['s1', 's2'], skipped: 1 });
      expect(mocks.settleExpiredSession).toHaveBeenCalledTimes(2);
      expect(mocks.settleExpiredSession).toHaveBeenCalledWith(
        { id: 's1', user_id: 7, machine_id: 'm1' },
        { notifyMachine: false, reason: 'resource_pressure' }
      );
      expect(mocks.settleExpiredSession).toHaveBeenCalledWith(
        { id: 's2', user_id: 7, machine_id: 'm1' },
        { notifyMachine: false, reason: 'resource_pressure' }
      );
      // 日志里要能看出是定时闲置回收触发的
      expect(mocks.logger.warn).toHaveBeenCalledWith(expect.stringContaining('定时闲置回收'));
    });

    it('回收的会话在库里不存在时跳过结算，不抛错', async () => {
      mocks.getAllConnectedMachines.mockReturnValue(['m1']);
      mocks.reclaimIdleSessions.mockResolvedValue({ reclaimed_session_ids: ['gone'], skipped: 0 });
      mocks.findById.mockResolvedValue(null);

      const results = await runIdleReclaimSweep();

      expect(results[0].reclaimedSessionIds).toEqual(['gone']);
      expect(mocks.settleExpiredSession).not.toHaveBeenCalled();
      expect(mocks.logger.warn).toHaveBeenCalledWith(expect.stringContaining('回收的会话在库里不存在'));
    });

    it('没有可回收的会话时静默：不打 info 也不打 warn', async () => {
      mocks.getAllConnectedMachines.mockReturnValue(['m1', 'm2']);

      await runIdleReclaimSweep();

      expect(mocks.logger.info).not.toHaveBeenCalled();
      expect(mocks.logger.warn).not.toHaveBeenCalled();
    });

    it('单台机器 RPC 出错按未回收处理，不影响其它机器', async () => {
      mocks.getAllConnectedMachines.mockReturnValue(['m-bad', 'm-good']);
      mocks.reclaimIdleSessions.mockImplementation(async (machineId: string) => {
        if (machineId === 'm-bad') {
          throw new Error('UNIMPLEMENTED');
        }
        return { reclaimed_session_ids: ['s9'], skipped: 0 };
      });
      mocks.findById.mockResolvedValue({ id: 's9', user_id: 1, machine_id: 'm-good' });

      const results = await runIdleReclaimSweep();

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ machineId: 'm-bad', reclaimedSessionIds: [], skipped: 0 });
      expect(results[1]).toEqual({ machineId: 'm-good', reclaimedSessionIds: ['s9'], skipped: 0 });
      expect(mocks.settleExpiredSession).toHaveBeenCalledTimes(1);
    });

    it('获取已连接机器列表失败时整轮跳过，不抛错', async () => {
      mocks.getAllConnectedMachines.mockImplementation(() => {
        throw new Error('connection manager gone');
      });

      await expect(runIdleReclaimSweep()).resolves.toEqual([]);
    });

    it('正在回收中的机器本轮跳过（与过载路径共用 in-flight 守卫）', async () => {
      mocks.getAllConnectedMachines.mockReturnValue(['m-slow', 'm-fast']);
      let enteredSlow!: () => void;
      let releaseSlow!: () => void;
      let enteredFast!: () => void;
      const enteredSlowP = new Promise<void>((resolve) => {
        enteredSlow = resolve;
      });
      const enteredFastP = new Promise<void>((resolve) => {
        enteredFast = resolve;
      });
      mocks.reclaimIdleSessions.mockImplementation(async (machineId: string) => {
        if (machineId === 'm-slow') {
          enteredSlow();
          await new Promise<void>((resolve) => {
            releaseSlow = resolve;
          });
          return { reclaimed_session_ids: [], skipped: 0 };
        }
        enteredFast();
        return { reclaimed_session_ids: [], skipped: 0 };
      });

      const first = runIdleReclaimSweep();
      // 第一轮已挂上 m-slow 的 in-flight 标记
      await enteredSlowP;
      const second = runIdleReclaimSweep();
      // 第二轮已越过 m-slow（跳过）、正在处理 m-fast，才放行第一轮——
      // 过早放行会让第一轮先收尾摘掉标记，第二轮就会合法地再进一次 m-slow
      await enteredFastP;
      expect(mocks.logger.info).toHaveBeenCalledWith(expect.stringContaining('定时闲置回收跳过 m-slow'));
      releaseSlow();
      await Promise.all([first, second]);

      const slowCalls = mocks.reclaimIdleSessions.mock.calls.filter(([id]) => id === 'm-slow');
      expect(slowCalls).toHaveLength(1);
    });
  });

  describe('startPeriodicIdleReclaim / stopPeriodicIdleReclaim', () => {
    it('IDLE_RECLAIM_SWEEP_ENABLED=false 时不启动', async () => {
      vi.useFakeTimers();
      envMock.IDLE_RECLAIM_SWEEP_ENABLED = 'false';

      const timer = startPeriodicIdleReclaim();

      expect(timer).toBeNull();
      await vi.advanceTimersByTimeAsync(600000);
      expect(mocks.getAllConnectedMachines).not.toHaveBeenCalled();
    });

    it('启动时打一条带配置的日志，间隔到期触发扫描', async () => {
      vi.useFakeTimers();
      envMock.IDLE_RECLAIM_SWEEP_INTERVAL_MS = 30000;
      envMock.IDLE_RECLAIM_SWEEP_MIN_MS = 900000;
      mocks.getAllConnectedMachines.mockReturnValue(['m1']);

      startPeriodicIdleReclaim();

      expect(mocks.logger.info).toHaveBeenCalledWith(expect.stringContaining('定时闲置回收已启动'));
      expect(mocks.logger.info).toHaveBeenCalledWith(expect.stringContaining('900000'));

      await vi.advanceTimersByTimeAsync(30000);
      expect(mocks.getAllConnectedMachines).toHaveBeenCalledTimes(1);
    });

    it('stop 之后不再触发，重复 start 返回同一个计时器', async () => {
      vi.useFakeTimers();
      mocks.getAllConnectedMachines.mockReturnValue(['m1']);

      const first = startPeriodicIdleReclaim();
      expect(first).not.toBeNull();
      expect(startPeriodicIdleReclaim()).toBe(first);

      stopPeriodicIdleReclaim();
      await vi.advanceTimersByTimeAsync(600000);
      expect(mocks.getAllConnectedMachines).not.toHaveBeenCalled();
    });
  });
});
