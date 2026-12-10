import { logger } from '@shared/utils/logger.js';
import { env } from '../config/env.js';

/**
 * 按浏览器启动结果熔断（管理端，进程内纯内存）
 *
 * 背景：机器端连续启动浏览器超时（30 秒内没等到 DevTools 端点）时，按负载阈值拦不住
 * （CPU 可能只有 82%），管理端还会按"最少会话数"不断往它上面派会话。
 * 这里按机器记录启动失败次数：连续失败达到阈值就进入冷却，冷却期内 findAvailable 不再选它，
 * 冷却期满自动恢复；冷却期内再失败则冷却时间指数退避（有上限）。启动成功一次即清零。
 *
 * 注意：本模块不 import 任何 model 或 machine-grpc 模块，避免循环依赖。
 */

/** 不算机器健康问题的会话级错误（用户 / 配额层面的拒绝，与机器能否启动浏览器无关） */
const SESSION_LEVEL_ERROR_PATTERNS = [
  '活跃的共享数据会话',
  '每个用户同时只能有 1 个共享数据会话',
  '已达到最大并发会话数上限',
  'Machine no longer available',
  // 云端网关上能力不可用的拒绝（调度上已经不会把这类请求派到网关，这里是双保险：
  // 走到的话是调用方配置问题，不是网关的机器故障，不该计入启动失败熔断）
  '远程会话暂不支持按会话代理',
  '共享登录态在远程会话不可用',
];

/** 判断启动失败是否属于机器健康问题：会话级错误返回 false，其余一律算 */
export function isMachineHealthFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (!message) {
    return true;
  }
  return !SESSION_LEVEL_ERROR_PATTERNS.some((pattern) => message.includes(pattern));
}

export interface MachineBreakerOptions {
  /** 连续失败多少次进入冷却；<= 0 表示永不熔断 */
  failureThreshold: number;
  /** 首次熔断的冷却时长（毫秒）；<= 0 表示永不熔断 */
  cooldownMs: number;
  /** 冷却时长上限（毫秒） */
  maxCooldownMs: number;
}

export interface MachineBreakerState {
  /** 当前连续失败次数 */
  failures: number;
  /** 连续熔断次数（用于指数退避），成功一次后清零 */
  trips: number;
  /** 冷却结束时刻（毫秒时间戳），不在冷却中为 null */
  cooldownUntil: number | null;
}

export interface MachineBreakerSnapshot extends MachineBreakerState {
  /** 剩余冷却时间（毫秒），不在冷却中为 0 */
  remainingMs: number;
}

const DEFAULT_OPTIONS: MachineBreakerOptions = {
  failureThreshold: env.MACHINE_BREAKER_FAILURE_THRESHOLD,
  cooldownMs: env.MACHINE_BREAKER_COOLDOWN_MS,
  maxCooldownMs: env.MACHINE_BREAKER_MAX_COOLDOWN_MS,
};

// env 被 mock 掉时字段可能是 undefined，统一回落到默认值
function resolveOption(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export class MachineCircuitBreaker {
  private readonly options: MachineBreakerOptions;
  private readonly states = new Map<string, MachineBreakerState>();

  constructor(options: Partial<MachineBreakerOptions> = {}) {
    this.options = {
      failureThreshold: resolveOption(options.failureThreshold, DEFAULT_OPTIONS.failureThreshold),
      cooldownMs: resolveOption(options.cooldownMs, DEFAULT_OPTIONS.cooldownMs),
      maxCooldownMs: resolveOption(options.maxCooldownMs, DEFAULT_OPTIONS.maxCooldownMs),
    };
  }

  /** 熔断功能是否开启（阈值或冷却时长 <= 0 时永不熔断） */
  private isEnabled(): boolean {
    return this.options.failureThreshold > 0 && this.options.cooldownMs > 0;
  }

  private getState(machineId: string): MachineBreakerState {
    let state = this.states.get(machineId);
    if (!state) {
      state = { failures: 0, trips: 0, cooldownUntil: null };
      this.states.set(machineId, state);
    }
    return state;
  }

  private isCoolingDown(state: MachineBreakerState, now: number): boolean {
    return state.cooldownUntil !== null && now < state.cooldownUntil;
  }

  /** 记录一次启动失败；会话级错误不计数 */
  recordLaunchFailure(machineId: string, error: unknown, now: number = Date.now()): void {
    if (!this.isEnabled() || !isMachineHealthFailure(error)) {
      return;
    }

    const state = this.getState(machineId);
    state.failures += 1;
    if (state.failures < this.options.failureThreshold) {
      return;
    }

    state.trips += 1;
    const cooldownMs = Math.min(this.options.cooldownMs * 2 ** (state.trips - 1), this.options.maxCooldownMs);
    state.cooldownUntil = now + cooldownMs;
    const failures = state.failures;
    state.failures = 0;

    const lastError = error instanceof Error ? error.message : String(error);
    logger.warn(
      `机器 ${machineId} 连续 ${failures} 次启动浏览器失败，` +
        `暂停分配 ${Math.round(cooldownMs / 1000)} 秒（第 ${state.trips} 次熔断）。最近一次错误: ${lastError}`
    );
  }

  /** 记录一次启动成功，清零失败计数和熔断状态 */
  recordLaunchSuccess(machineId: string): void {
    const state = this.states.get(machineId);
    if (!state) {
      return;
    }
    if (state.trips > 0) {
      logger.info(`机器 ${machineId} 启动浏览器恢复正常，重新参与分配`);
    }
    state.failures = 0;
    state.trips = 0;
    state.cooldownUntil = null;
  }

  /** 机器是否处于熔断冷却中 */
  isTripped(machineId: string, now: number = Date.now()): boolean {
    const state = this.states.get(machineId);
    return state !== undefined && this.isCoolingDown(state, now);
  }

  /** 处于熔断冷却中的机器 id 列表 */
  getTrippedMachineIds(now: number = Date.now()): string[] {
    const tripped: string[] = [];
    for (const [machineId, state] of this.states) {
      if (this.isCoolingDown(state, now)) {
        tripped.push(machineId);
      }
    }
    return tripped;
  }

  /** 某台机器的剩余冷却时间（毫秒）；不在冷却中为 0 */
  getCooldownRemainingMs(machineId: string, now: number = Date.now()): number {
    const state = this.states.get(machineId);
    if (!state || !this.isCoolingDown(state, now)) {
      return 0;
    }
    return Math.max((state.cooldownUntil ?? 0) - now, 0);
  }

  /** 每台有记录的机器的当前状态 */
  getSnapshot(now: number = Date.now()): Record<string, MachineBreakerSnapshot> {
    const snapshot: Record<string, MachineBreakerSnapshot> = {};
    for (const [machineId, state] of this.states) {
      snapshot[machineId] = {
        failures: state.failures,
        trips: state.trips,
        cooldownUntil: state.cooldownUntil,
        remainingMs: this.isCoolingDown(state, now) ? Math.max((state.cooldownUntil ?? 0) - now, 0) : 0,
      };
    }
    return snapshot;
  }

  /** 清空全部记录 */
  resetAll(): void {
    this.states.clear();
  }
}

export const machineBreaker = new MachineCircuitBreaker();
