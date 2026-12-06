/**
 * 按 key 节流重复日志（issue #108）：客户端对一个已不存在的会话每分钟重连一次，
 * 每次都记一条的话 90 分钟就是 60+ 条同样的日志。
 *
 * 规则：同一个 key 第一次立即记；之后一个窗口内的重复只累计；窗口到点时把累计次数打一条
 * （窗口内没有重复就不打）。窗口结束后同一个 key 再来，重新算第一次。
 *
 * 表有上限：机器人可以拿一堆不存在的 id 来打，满了就淘汰最老的条目；每个条目的定时器到点会把自己删掉，
 * 所以没有后续请求时表会自己清空。
 */

import { logger } from '@shared/utils/logger.js';

export const RECONNECT_THROTTLE_WINDOW_MS = 60_000;
export const RECONNECT_THROTTLE_MAX_ENTRIES = 5_000;

interface Entry {
  /** 这个窗口内第一次之后又来了几次 */
  repeats: number;
  timer: ReturnType<typeof setTimeout>;
}

export interface ReconnectThrottleOptions {
  windowMs?: number;
  maxEntries?: number;
  /** 窗口到点、且窗口内有重复时调用 */
  onSummary: (key: string, repeats: number) => void;
}

export class ReconnectThrottle {
  readonly windowMs: number;
  readonly maxEntries: number;
  private readonly entries = new Map<string, Entry>();
  private readonly onSummary: (key: string, repeats: number) => void;

  constructor(options: ReconnectThrottleOptions) {
    this.windowMs = options.windowMs ?? RECONNECT_THROTTLE_WINDOW_MS;
    this.maxEntries = options.maxEntries ?? RECONNECT_THROTTLE_MAX_ENTRIES;
    this.onSummary = options.onSummary;
  }

  get size(): number {
    return this.entries.size;
  }

  /** @returns 这一次要不要打日志（每个 key 每个窗口只有第一次是 true） */
  record(key: string): boolean {
    const existing = this.entries.get(key);
    if (existing) {
      existing.repeats += 1;
      return false;
    }

    if (this.entries.size >= this.maxEntries) {
      // 所有条目的窗口一样长，最早插入的最早到期：淘汰它（顺便取消它的定时器）
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.clearTimer(this.entries.get(oldestKey));
        this.entries.delete(oldestKey);
      }
    }

    const entry: Entry = { repeats: 0, timer: null as unknown as ReturnType<typeof setTimeout> };
    entry.timer = setTimeout(() => {
      // 只有还在表里的条目才打（被淘汰的不打）
      if (this.entries.get(key) === entry) {
        this.entries.delete(key);
        if (entry.repeats > 0) {
          this.onSummary(key, entry.repeats);
        }
      }
    }, this.windowMs);
    // 不阻止进程退出
    entry.timer.unref?.();
    this.entries.set(key, entry);
    return true;
  }

  /** 清空表并取消所有未到点的定时器 */
  reset(): void {
    for (const entry of this.entries.values()) {
      this.clearTimer(entry);
    }
    this.entries.clear();
  }

  private clearTimer(entry: Entry | undefined): void {
    if (entry?.timer) {
      clearTimeout(entry.timer);
      entry.timer = null as unknown as ReturnType<typeof setTimeout>;
    }
  }
}

/**
 * 机器端 CDP 代理共用的一张表，按会话 id 节流。
 * 「会话第一次被拒」的那条日志由 proxy.service.ts 打；这里只负责到点的汇总。
 */
export const sessionEndedThrottle = new ReconnectThrottle({
  onSummary: (sessionId, repeats) => {
    logger.warn(
      `CDP 代理拒绝：会话 ${sessionId} 不存在或已结束，近 ${RECONNECT_THROTTLE_WINDOW_MS / 1000} 秒重连 ${repeats} 次（已回 410，客户端应停止重连、重新创建会话）`
    );
  },
});
