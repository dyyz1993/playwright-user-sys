/**
 * MachineCircuitBreaker 单元测试
 * 验证按浏览器启动结果熔断：阈值、冷却、指数退避、成功清零、会话级错误不计数
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import {
  MachineCircuitBreaker,
  isMachineHealthFailure,
  machineBreaker,
} from '../../../services/machine-circuit-breaker.service.js';
import { logger } from '@shared/utils/logger.js';

const TIMEOUT_ERROR = new Error('gRPC call timeout: LaunchBrowser machine-001');
const T0 = 1760000000000;

function createBreaker(
  overrides: Partial<{ failureThreshold: number; cooldownMs: number; maxCooldownMs: number }> = {}
) {
  return new MachineCircuitBreaker({
    failureThreshold: 2,
    cooldownMs: 1000,
    maxCooldownMs: 4000,
    ...overrides,
  });
}

describe('isMachineHealthFailure', () => {
  it('会话级错误不算机器健康问题', () => {
    expect(isMachineHealthFailure(new Error('已存在活跃的共享数据会话'))).toBe(false);
    expect(isMachineHealthFailure(new Error('每个用户同时只能有 1 个共享数据会话'))).toBe(false);
    expect(isMachineHealthFailure(new Error('已达到最大并发会话数上限'))).toBe(false);
    expect(isMachineHealthFailure(new Error('Machine no longer available'))).toBe(false);
    // 云端网关上的能力不可用拒绝：调用方配置问题，不算网关的机器故障（云端浏览器池化调度）
    expect(isMachineHealthFailure(new Error('远程会话暂不支持按会话代理'))).toBe(false);
    expect(isMachineHealthFailure(new Error('共享登录态在远程会话不可用'))).toBe(false);
  });

  it('启动超时、gRPC 不可用、Chrome 启动失败等一律算', () => {
    expect(isMachineHealthFailure(new Error('gRPC call timeout: LaunchBrowser machine-001'))).toBe(true);
    expect(isMachineHealthFailure(new Error('14 UNAVAILABLE: No connection established'))).toBe(true);
    expect(isMachineHealthFailure(new Error('4 DEADLINE_EXCEEDED'))).toBe(true);
    expect(isMachineHealthFailure(new Error('Timed out after 30000 ms while waiting for the WS endpoint'))).toBe(true);
    expect(isMachineHealthFailure(new Error('启动浏览器超时'))).toBe(true);
    expect(isMachineHealthFailure(new Error('Failed to launch: browserType.launch: Chrome failed to start'))).toBe(
      true
    );
  });

  it('没有 message 的错误算机器健康问题', () => {
    expect(isMachineHealthFailure({})).toBe(true);
    expect(isMachineHealthFailure(undefined)).toBe(true);
    expect(isMachineHealthFailure(new Error(''))).toBe(true);
  });
});

describe('MachineCircuitBreaker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未达到阈值时不熔断', () => {
    const breaker = createBreaker({ failureThreshold: 2 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);
    expect(breaker.isTripped('m1', T0 + 1)).toBe(false);
    expect(breaker.getSnapshot(T0)).toEqual({ m1: { failures: 1, trips: 0, cooldownUntil: null, remainingMs: 0 } });
  });

  it('连续失败达到阈值进入冷却，冷却期内 isTripped 为真', () => {
    const breaker = createBreaker({ failureThreshold: 2, cooldownMs: 1000 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0 + 10);

    expect(breaker.isTripped('m1', T0 + 10)).toBe(true);
    expect(breaker.getTrippedMachineIds(T0 + 1000)).toEqual(['m1']);
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      expect.stringMatching(/m1 连续 2 次启动浏览器失败.*暂停分配 1 秒.*gRPC call timeout/)
    );
    // 熔断后失败次数清零
    expect(breaker.getSnapshot(T0 + 10).m1).toMatchObject({ failures: 0, trips: 1, cooldownUntil: T0 + 10 + 1000 });
  });

  it('冷却期满自动恢复（isTripped 为假）', () => {
    const breaker = createBreaker({ failureThreshold: 1, cooldownMs: 1000 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);

    expect(breaker.isTripped('m1', T0 + 999)).toBe(true);
    expect(breaker.isTripped('m1', T0 + 1000)).toBe(false);
    expect(breaker.getTrippedMachineIds(T0 + 1000)).toEqual([]);
    // 冷却结束后 remainingMs 为 0，trips 保留用于下次退避
    expect(breaker.getSnapshot(T0 + 1000).m1).toMatchObject({ trips: 1, remainingMs: 0 });
  });

  it('冷却期内再失败冷却时间翻倍且有上限', () => {
    const breaker = createBreaker({ failureThreshold: 1, cooldownMs: 1000, maxCooldownMs: 4000 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);
    expect(breaker.getSnapshot(T0).m1.cooldownUntil).toBe(T0 + 1000);

    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0 + 100);
    expect(breaker.getSnapshot(T0).m1).toMatchObject({ trips: 2, cooldownUntil: T0 + 100 + 2000 });

    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0 + 200);
    expect(breaker.getSnapshot(T0).m1).toMatchObject({ trips: 3, cooldownUntil: T0 + 200 + 4000 });

    // 8000 超过上限，夹到 4000
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0 + 300);
    expect(breaker.getSnapshot(T0).m1).toMatchObject({ trips: 4, cooldownUntil: T0 + 300 + 4000 });
  });

  it('冷却期满后再次失败 trips 继续累加（没有成功就不会清零）', () => {
    const breaker = createBreaker({ failureThreshold: 1, cooldownMs: 1000, maxCooldownMs: 4000 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);
    expect(breaker.isTripped('m1', T0 + 5000)).toBe(false);

    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0 + 5000);
    expect(breaker.getSnapshot(T0).m1).toMatchObject({ trips: 2, cooldownUntil: T0 + 5000 + 2000 });
  });

  it('成功后清零；之前熔断过时打 info', () => {
    const breaker = createBreaker({ failureThreshold: 1, cooldownMs: 1000 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);
    expect(breaker.isTripped('m1', T0 + 1)).toBe(true);

    breaker.recordLaunchSuccess('m1');

    expect(breaker.isTripped('m1', T0 + 1)).toBe(false);
    expect(breaker.getSnapshot(T0).m1).toEqual({ failures: 0, trips: 0, cooldownUntil: null, remainingMs: 0 });
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith('机器 m1 启动浏览器恢复正常，重新参与分配');
  });

  it('未熔断过的机器启动成功只清失败计数，不打 info', () => {
    const breaker = createBreaker({ failureThreshold: 3 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);
    breaker.recordLaunchSuccess('m1');

    expect(breaker.getSnapshot(T0).m1).toEqual({ failures: 0, trips: 0, cooldownUntil: null, remainingMs: 0 });
    expect(vi.mocked(logger.info)).not.toHaveBeenCalled();
  });

  it('会话级错误不计数、不熔断', () => {
    const breaker = createBreaker({ failureThreshold: 1, cooldownMs: 1000 });
    breaker.recordLaunchFailure('m1', new Error('已存在活跃的共享数据会话'), T0);
    breaker.recordLaunchFailure('m1', new Error('已达到最大并发会话数上限'), T0);

    expect(breaker.isTripped('m1', T0)).toBe(false);
    expect(breaker.getSnapshot(T0)).toEqual({});
  });

  it('阈值为 0 时永不熔断', () => {
    const breaker = createBreaker({ failureThreshold: 0, cooldownMs: 1000 });
    for (let i = 0; i < 5; i += 1) {
      breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0 + i);
    }
    expect(breaker.isTripped('m1', T0 + 10)).toBe(false);
    expect(breaker.getSnapshot(T0)).toEqual({});
  });

  it('冷却时长为 0 时永不熔断', () => {
    const breaker = createBreaker({ failureThreshold: 1, cooldownMs: 0 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);
    expect(breaker.isTripped('m1', T0)).toBe(false);
    expect(breaker.getSnapshot(T0)).toEqual({});
  });

  it('多台机器互不影响；getSnapshot 只含有记录的机器', () => {
    const breaker = createBreaker({ failureThreshold: 1, cooldownMs: 1000, maxCooldownMs: 4000 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);
    breaker.recordLaunchFailure('m2', new Error('启动浏览器超时'), T0 + 500);

    expect(breaker.getTrippedMachineIds(T0 + 600).sort()).toEqual(['m1', 'm2']);
    expect(breaker.isTripped('m3', T0)).toBe(false);
    expect(Object.keys(breaker.getSnapshot(T0 + 600)).sort()).toEqual(['m1', 'm2']);
    expect(breaker.getSnapshot(T0 + 600)).toEqual({
      m1: { failures: 0, trips: 1, cooldownUntil: T0 + 1000, remainingMs: 400 },
      m2: { failures: 0, trips: 1, cooldownUntil: T0 + 1500, remainingMs: 900 },
    });
  });

  it('getCooldownRemainingMs：冷却中返回剩余时间，冷却结束 / 没记录 / 启动成功后为 0', () => {
    const breaker = createBreaker({ failureThreshold: 1, cooldownMs: 1000, maxCooldownMs: 4000 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);

    expect(breaker.getCooldownRemainingMs('m1', T0)).toBe(1000);
    expect(breaker.getCooldownRemainingMs('m1', T0 + 400)).toBe(600);
    // 冷却已结束：不返回负数
    expect(breaker.getCooldownRemainingMs('m1', T0 + 5000)).toBe(0);
    // 没有记录的机器
    expect(breaker.getCooldownRemainingMs('m2', T0)).toBe(0);

    // 冷却期内启动成功会提前结束冷却
    breaker.recordLaunchSuccess('m1');
    expect(breaker.getCooldownRemainingMs('m1', T0 + 100)).toBe(0);
  });

  it('resetAll 清空全部记录', () => {
    const breaker = createBreaker({ failureThreshold: 1 });
    breaker.recordLaunchFailure('m1', TIMEOUT_ERROR, T0);
    breaker.resetAll();
    expect(breaker.getSnapshot(T0)).toEqual({});
    expect(breaker.isTripped('m1', T0)).toBe(false);
  });

  it('导出的单例 machineBreaker 可用', () => {
    machineBreaker.resetAll();
    machineBreaker.recordLaunchFailure('singleton-1', TIMEOUT_ERROR, T0);
    expect(typeof machineBreaker.isTripped('singleton-1', T0)).toBe('boolean');
    machineBreaker.resetAll();
    expect(machineBreaker.getSnapshot(T0)).toEqual({});
  });
});
