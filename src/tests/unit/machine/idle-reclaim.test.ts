/**
 * 机器端：空闲回收（#99 / #100 的机器端部分）
 * - startActivityReporting：每 ACTIVITY_REPORT_INTERVAL 巡检一次，已连接会话客户端连续
 *   sessionActivityTimeout 没发数据消息 → 以 idle_timeout 关闭
 * - reclaimIdleSessions：资源紧张时管理端发起的提前回收（resource_pressure）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockConfig = vi.hoisted(() => ({
  CONFIG: {
    activityReportInterval: 100,
    sessionActivityTimeout: 1000,
    sessionTimeout: 0,
    disconnectionTimeout: 10000,
    sessionIdleReclaimMinMs: 300000,
  },
}));

vi.mock('../../../machine/config.js', () => ({ CONFIG: mockConfig.CONFIG, default: mockConfig.CONFIG }));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import {
  startActivityReporting,
  stopActivityReporting,
  updateActivity,
  listIdleSessions,
  reclaimIdleSessions,
} from '../../../machine/browser-connection.js';
import type { ConnectionState } from '../../../machine/browser-connection.js';
import type { SessionInfo } from '../../../machine/types.js';

const T0 = 1_700_000_000_000;

function makeState(): ConnectionState {
  return {
    sessions: new Map(),
    connections: new Map(),
    disconnectionTimers: new Map(),
    connectTimers: new Map(),
    emit: vi.fn(),
  };
}

/** 登记一个「浏览器活着 + 客户端已连接」的会话；idleMs = 距上次活动多久 */
function addConnectedSession(state: ConnectionState, sessionId: string, idleMs: number): void {
  const lastActivity = T0 - idleMs;
  state.sessions.set(sessionId, { sessionId, lastActivity } as unknown as SessionInfo);
  state.connections.set(sessionId, { connectedAt: T0 - 3600_000, lastActivity, totalConnectedTime: 0 });
}

/** 和真实的 closeBrowser 一样：关完把会话 / 连接记录摘掉（默认成功） */
function realisticClose(state: ConnectionState) {
  return vi.fn(async (sessionId: string, _reason: string) => {
    state.connections.delete(sessionId);
    state.sessions.delete(sessionId);
    return true;
  });
}

function lastWarnText(): string {
  return mockLogger.warn.mock.calls.map((call) => call.join(' ')).at(-1) ?? '';
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  mockConfig.CONFIG.sessionActivityTimeout = 1000;
  mockConfig.CONFIG.activityReportInterval = 100;
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('空闲巡检 startActivityReporting（M2）', () => {
  it('IR-01: 空闲到阈值 → 用 idle_timeout 关闭，warn 日志带 sessionId / 空闲秒数 / 阈值', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-idle', 1000);
    const closeSession = vi.fn().mockResolvedValue(true);

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(100);
    stopActivityReporting(interval);

    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(closeSession).toHaveBeenCalledWith('sess-idle', 'idle_timeout');
    expect(lastWarnText()).toContain('sess-idle');
    expect(lastWarnText()).toContain('1'); // 已空闲秒数
    expect(lastWarnText()).toContain('1000'); // 阈值（毫秒）
  });

  it('IR-02: 空闲时长刚好等于阈值 → 回收（>= 而不是 >）', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-edge', 999);
    const closeSession = vi.fn().mockResolvedValue(true);

    const interval = startActivityReporting(state, closeSession);
    // 100ms 后巡检：空闲 1099ms ≥ 1000ms
    await vi.advanceTimersByTimeAsync(100);
    stopActivityReporting(interval);

    expect(closeSession).toHaveBeenCalledWith('sess-edge', 'idle_timeout');
  });

  it('IR-03: 巡检间隔内客户端有数据消息（updateActivity）→ 不关', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-busy', 950);
    const closeSession = vi.fn().mockResolvedValue(true);

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(50);
    // 客户端发来一帧 CDP 消息
    vi.setSystemTime(T0 + 50);
    updateActivity(state, 'sess-busy');
    await vi.advanceTimersByTimeAsync(500);
    stopActivityReporting(interval);

    expect(closeSession).not.toHaveBeenCalled();
    expect(state.connections.get('sess-busy')?.lastActivity).toBe(T0 + 50);
  });

  it('IR-04: 阈值 0（SESSION_ACTIVITY_TIMEOUT=0）→ 空闲再久也不关', async () => {
    mockConfig.CONFIG.sessionActivityTimeout = 0;
    const state = makeState();
    addConnectedSession(state, 'sess-forever', 24 * 3600_000);
    const closeSession = vi.fn().mockResolvedValue(true);

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(1000);
    stopActivityReporting(interval);

    expect(closeSession).not.toHaveBeenCalled();
  });

  it('IR-05: 负数阈值同样视为关闭', async () => {
    mockConfig.CONFIG.sessionActivityTimeout = -1;
    const state = makeState();
    addConnectedSession(state, 'sess-neg', 24 * 3600_000);
    const closeSession = vi.fn().mockResolvedValue(true);

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(1000);
    stopActivityReporting(interval);

    expect(closeSession).not.toHaveBeenCalled();
  });

  it('IR-06: 在断开流程里的会话（disconnectionTimers 有）不重复触发，交给 DISCONNECTION_TIMEOUT', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-leaving', 5000);
    state.disconnectionTimers.set(
      'sess-leaving',
      setTimeout(() => {}, 10_000)
    );
    addConnectedSession(state, 'sess-idle', 5000);
    const closeSession = realisticClose(state);

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(300);
    stopActivityReporting(interval);

    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(closeSession).toHaveBeenCalledWith('sess-idle', 'idle_timeout');
  });

  it('IR-07: 关闭完成前不重复触发：关闭挂起时连续多轮巡检只调一次、只打一条 warn', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-slow', 5000);
    let finishClose: (success: boolean) => void = () => {};
    const closeSession = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishClose = resolve;
        })
    );

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(1000); // 10 轮巡检
    expect(closeSession).toHaveBeenCalledTimes(1);
    const warnCount = mockLogger.warn.mock.calls.length;
    expect(warnCount).toBe(1);

    // 关闭完成（会话已从 connections 摘掉）→ 之后不再有动作
    state.connections.delete('sess-slow');
    state.sessions.delete('sess-slow');
    finishClose(true);
    await vi.advanceTimersByTimeAsync(500);
    stopActivityReporting(interval);

    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
  });

  it('IR-08: 关闭完成但会话还在（关闭返回 false）→ 下一轮可以再次触发，不会被永久卡住', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-stuck', 5000);
    const closeSession = vi.fn().mockResolvedValue(false);

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(100);
    expect(closeSession).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    stopActivityReporting(interval);

    expect(closeSession).toHaveBeenCalledTimes(2);
  });

  it('IR-09: 关闭函数抛错 → 记 error、不算未处理拒绝，下一轮继续巡检', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-boom', 5000);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const closeSession = realisticClose(state);
    closeSession.mockRejectedValueOnce(new Error('close failed'));

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(300);
    stopActivityReporting(interval);
    await vi.advanceTimersByTimeAsync(0);
    process.off('unhandledRejection', unhandled);

    expect(closeSession).toHaveBeenCalledTimes(2);
    expect(mockLogger.error).toHaveBeenCalled();
    expect(lastErrorText()).toContain('sess-boom');
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('IR-10: 连接记录还在、但浏览器已经不在了（sessions 没有）→ 不触发关闭', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-ghost', 5000);
    state.sessions.delete('sess-ghost');
    const closeSession = vi.fn().mockResolvedValue(false);

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(500);
    stopActivityReporting(interval);

    expect(closeSession).not.toHaveBeenCalled();
  });

  it('IR-11: 多个空闲会话同一轮各自关闭', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-a', 3000);
    addConnectedSession(state, 'sess-b', 4000);
    addConnectedSession(state, 'sess-c', 10);
    const closeSession = vi.fn().mockResolvedValue(true);

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(100);
    stopActivityReporting(interval);

    expect(closeSession.mock.calls.map(([sessionId]) => sessionId).sort()).toEqual(['sess-a', 'sess-b']);
  });

  it('IR-12: 从未接入过客户端的会话（只有 sessions 没有 connections）不受空闲巡检影响', async () => {
    const state = makeState();
    state.sessions.set('sess-waiting', { sessionId: 'sess-waiting' } as unknown as SessionInfo);
    const closeSession = vi.fn().mockResolvedValue(true);

    const interval = startActivityReporting(state, closeSession);
    await vi.advanceTimersByTimeAsync(1000);
    stopActivityReporting(interval);

    expect(closeSession).not.toHaveBeenCalled();
  });
});

function lastErrorText(): string {
  return mockLogger.error.mock.calls.map((call) => call.join(' ')).at(-1) ?? '';
}

describe('listIdleSessions（M4）', () => {
  it('LS-01: 列出已连接且浏览器活着的会话的空闲时长和接入时间', () => {
    const state = makeState();
    addConnectedSession(state, 'sess-a', 1000);
    addConnectedSession(state, 'sess-b', 250);
    addConnectedSession(state, 'sess-ghost', 99);
    state.sessions.delete('sess-ghost');

    // lastActivity 是原始时间戳（不经过 now - idleMs 的换算），心跳原样带给管理端（issue #107）
    expect(listIdleSessions(state, T0)).toEqual([
      { sessionId: 'sess-a', idleMs: 1000, connectedAt: T0 - 3600_000, lastActivity: T0 - 1000 },
      { sessionId: 'sess-b', idleMs: 250, connectedAt: T0 - 3600_000, lastActivity: T0 - 250 },
    ]);
  });

  it('LS-02: 不传 now 时用当前时间', () => {
    const state = makeState();
    addConnectedSession(state, 'sess-a', 1000);
    vi.setSystemTime(T0 + 500);
    expect(listIdleSessions(state)[0]?.idleMs).toBe(1500);
  });
});

describe('提前回收 reclaimIdleSessions（M4）', () => {
  const OPTIONS = { minIdleMs: 60_000, maxCount: 10 };

  it('RR-01: 候选 = 已连接 + 浏览器活着 + 不在断开流程 + 空闲 ≥ minIdleMs', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-candidate', 60_000);
    addConnectedSession(state, 'sess-active', 59_999);
    addConnectedSession(state, 'sess-leaving', 120_000);
    state.disconnectionTimers.set(
      'sess-leaving',
      setTimeout(() => {}, 10_000)
    );
    addConnectedSession(state, 'sess-ghost', 120_000);
    state.sessions.delete('sess-ghost');
    state.sessions.set('sess-never-connected', { sessionId: 'sess-never-connected' } as unknown as SessionInfo);
    const closeSession = vi.fn().mockResolvedValue(true);

    const result = await reclaimIdleSessions(state, OPTIONS, closeSession, T0);

    expect(result).toEqual({ reclaimed: ['sess-candidate'], skipped: 0 });
    expect(closeSession).toHaveBeenCalledTimes(1);
  });

  it('RR-02: 空闲最久的先回收；空闲时长完全相同时按 sessionId 排序', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-mid', 70_000);
    addConnectedSession(state, 'sess-zzz', 100_000);
    addConnectedSession(state, 'sess-aaa', 100_000);
    addConnectedSession(state, 'sess-newest', 61_000);
    const closeSession = vi.fn().mockResolvedValue(true);

    const result = await reclaimIdleSessions(state, OPTIONS, closeSession, T0);

    expect(closeSession.mock.calls.map(([sessionId]) => sessionId)).toEqual([
      'sess-aaa',
      'sess-zzz',
      'sess-mid',
      'sess-newest',
    ]);
    expect(result.reclaimed).toEqual(['sess-aaa', 'sess-zzz', 'sess-mid', 'sess-newest']);
    expect(result.skipped).toBe(0);
  });

  it('RR-03: 最多回收 maxCount 个（取空闲最久的那几个）', async () => {
    const state = makeState();
    for (const [sessionId, idle] of [
      ['sess-d', 50_000],
      ['sess-c', 90_000],
      ['sess-b', 70_000],
      ['sess-a', 80_000],
    ] as const) {
      addConnectedSession(state, sessionId, idle);
    }
    const closeSession = vi.fn().mockResolvedValue(true);

    const result = await reclaimIdleSessions(state, { minIdleMs: 60_000, maxCount: 2 }, closeSession, T0);

    expect(closeSession.mock.calls.map(([sessionId]) => sessionId)).toEqual(['sess-c', 'sess-a']);
    expect(result).toEqual({ reclaimed: ['sess-c', 'sess-a'], skipped: 0 });
  });

  it('RR-03b: maxCount = 0 → 什么都不回收', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-a', 500_000);
    const closeSession = vi.fn().mockResolvedValue(true);

    const result = await reclaimIdleSessions(state, { minIdleMs: 60_000, maxCount: 0 }, closeSession, T0);

    expect(result).toEqual({ reclaimed: [], skipped: 0 });
    expect(closeSession).not.toHaveBeenCalled();
  });

  it('RR-04: 逐个关闭：上一个关闭完成前不会开始关下一个', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-1', 300_000);
    addConnectedSession(state, 'sess-2', 200_000);
    addConnectedSession(state, 'sess-3', 100_000);
    const events: string[] = [];
    const closeSession = vi.fn(async (sessionId: string) => {
      events.push(`start:${sessionId}`);
      await Promise.resolve();
      await Promise.resolve();
      events.push(`end:${sessionId}`);
      return true;
    });

    await reclaimIdleSessions(state, OPTIONS, closeSession, T0);

    expect(events).toEqual(['start:sess-1', 'end:sess-1', 'start:sess-2', 'end:sess-2', 'start:sess-3', 'end:sess-3']);
  });

  it('RR-05: 选中后、轮到它关闭前客户端又发了消息 → 跳过并计入 skipped（活跃会话任何时候不被回收）', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-oldest', 300_000);
    addConnectedSession(state, 'sess-second', 200_000);
    // 关第一个会话要花 10 秒
    const closeSession = vi.fn(async (sessionId: string) => {
      if (sessionId === 'sess-oldest') {
        await new Promise((resolve) => setTimeout(resolve, 10_000));
      }
      state.connections.delete(sessionId);
      state.sessions.delete(sessionId);
      return true;
    });

    const pending = reclaimIdleSessions(state, OPTIONS, closeSession, T0);
    await vi.advanceTimersByTimeAsync(5_000);
    // 第一个会话还在关：此刻 sess-second 空闲 205 秒，如果现在轮到它仍会被回收
    expect(closeSession).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 5_000);
    updateActivity(state, 'sess-second'); // 它的客户端开始发消息了
    await vi.advanceTimersByTimeAsync(5_000); // 第一个会话关闭完成，轮到 sess-second
    const result = await pending;

    expect(closeSession.mock.calls.map(([sessionId]) => sessionId)).toEqual(['sess-oldest']);
    expect(state.connections.has('sess-second')).toBe(true);
    expect(result).toEqual({ reclaimed: ['sess-oldest'], skipped: 1 });
    expect(mockLogger.info.mock.calls.map((call) => call.join(' ')).some((text) => text.includes('sess-second'))).toBe(
      true
    );
  });

  it('RR-05b: 第一个会话关闭期间时钟往前走、另一个候选仍然没活动 → 照常回收', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-oldest', 300_000);
    addConnectedSession(state, 'sess-second', 200_000);
    const closeSession = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      return true;
    });

    const pending = reclaimIdleSessions(state, OPTIONS, closeSession, T0);
    await vi.advanceTimersByTimeAsync(10_000); // 第一个会话关闭中
    await vi.advanceTimersByTimeAsync(10_000); // 第二个会话关闭中
    const result = await pending;

    expect(result).toEqual({ reclaimed: ['sess-oldest', 'sess-second'], skipped: 0 });
  });

  it('RR-06: 关闭原因是 resource_pressure', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-a', 500_000);
    const closeSession = vi.fn().mockResolvedValue(true);

    await reclaimIdleSessions(state, OPTIONS, closeSession, T0);

    expect(closeSession).toHaveBeenCalledWith('sess-a', 'resource_pressure');
  });

  it('RR-07: 关闭函数返回 false（会话已不在）→ 不计入 reclaimed，计入 skipped', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-gone', 500_000);
    addConnectedSession(state, 'sess-ok', 400_000);
    const closeSession = vi.fn(async (sessionId: string) => sessionId === 'sess-ok');

    const result = await reclaimIdleSessions(state, OPTIONS, closeSession, T0);

    expect(result).toEqual({ reclaimed: ['sess-ok'], skipped: 1 });
  });

  it('RR-07b: 关闭函数抛错 → 记 error、不中断后面的候选', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-boom', 500_000);
    addConnectedSession(state, 'sess-ok', 400_000);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const closeSession = vi.fn(async (sessionId: string) => {
      if (sessionId === 'sess-boom') throw new Error('close failed');
      return true;
    });

    const result = await reclaimIdleSessions(state, OPTIONS, closeSession, T0);
    await Promise.resolve();
    process.off('unhandledRejection', unhandled);

    expect(result).toEqual({ reclaimed: ['sess-ok'], skipped: 1 });
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('RR-08: 轮到候选时会话已经不在了（被别的路径关掉）→ 跳过并计入 skipped，不调用关闭', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-a', 500_000);
    addConnectedSession(state, 'sess-b', 400_000);
    const closeSession = vi.fn(async (sessionId: string) => {
      if (sessionId === 'sess-a') {
        // 关 sess-a 期间，sess-b 走断开流程被 DISCONNECTION_TIMEOUT 关掉了
        state.connections.delete('sess-b');
        state.sessions.delete('sess-b');
      }
      return true;
    });

    const result = await reclaimIdleSessions(state, OPTIONS, closeSession, T0);

    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ reclaimed: ['sess-a'], skipped: 1 });
  });

  it('RR-09: 轮到候选时它进了断开流程 → 跳过并计入 skipped（交给 DISCONNECTION_TIMEOUT）', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-a', 500_000);
    addConnectedSession(state, 'sess-b', 400_000);
    const closeSession = vi.fn(async (sessionId: string) => {
      if (sessionId === 'sess-a') {
        state.disconnectionTimers.set(
          'sess-b',
          setTimeout(() => {}, 10_000)
        );
      }
      return true;
    });

    const result = await reclaimIdleSessions(state, OPTIONS, closeSession, T0);

    expect(result).toEqual({ reclaimed: ['sess-a'], skipped: 1 });
  });

  it('RR-10: 没有候选 → 空结果，不调用关闭', async () => {
    const state = makeState();
    addConnectedSession(state, 'sess-active', 1_000);
    const closeSession = vi.fn().mockResolvedValue(true);

    const result = await reclaimIdleSessions(state, OPTIONS, closeSession, T0);

    expect(result).toEqual({ reclaimed: [], skipped: 0 });
    expect(closeSession).not.toHaveBeenCalled();
  });
});
