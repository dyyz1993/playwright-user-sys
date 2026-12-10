/**
 * 等待「某个会话的新截图」的小组件（管理端截图接口用）。
 *
 * 背景：GET /api/sessions/:id/screenshot 发完 request_screenshot 后原先固定 sleep 3 秒就去读库，
 * 但云端会话的机器端截图要好几秒才回报，接口一直返回启动时的空白页。
 * 现在改成：发请求前先在这里登记等待，机器回报 session_screenshot（handleSessionScreenshot 落库成功后）
 * 唤醒等待者；截图失败（session_screenshot_failed）也唤醒。等待和上限先到为准，之后照旧返回会话上现有的图。
 * 上限分本地 / 云端两档（resolveScreenshotWaitTimeoutMs）：云端链路慢，等得久一点。
 */

import { logger } from '@shared/utils/logger.js';

/** 本地会话等待新截图的上限默认值（毫秒），可用环境变量 SCREENSHOT_WAIT_TIMEOUT_MS 覆盖 */
export const SCREENSHOT_WAIT_TIMEOUT_MS = 8000;

/** 云端会话等待新截图的上限默认值（毫秒），可用环境变量 REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS 覆盖。
 * 实测云端慢的时候 12~23 秒才存下新图（2026-12-10 真实网关 5 轮），8 秒会等成旧图 */
export const REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS = 20000;

const MIN_SCREENSHOT_WAIT_TIMEOUT_MS = 1000;
const MAX_SCREENSHOT_WAIT_TIMEOUT_MS = 60000;

/** 已经 warn 过的环境变量名：非法取值只提示一次，别每次请求都刷屏 */
const warnedInvalidScreenshotWaitEnv = new Set<string>();

function resolveScreenshotWaitEnvTimeoutMs(envName: string, fallbackMs: number): number {
  const raw = process.env[envName];
  if (raw === undefined || raw.trim() === '') return fallbackMs;
  const parsed = Number(raw);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_SCREENSHOT_WAIT_TIMEOUT_MS ||
    parsed > MAX_SCREENSHOT_WAIT_TIMEOUT_MS
  ) {
    if (!warnedInvalidScreenshotWaitEnv.has(envName)) {
      warnedInvalidScreenshotWaitEnv.add(envName);
      logger.warn(
        `环境变量 ${envName}=${raw} 无效（需要 ${MIN_SCREENSHOT_WAIT_TIMEOUT_MS}~${MAX_SCREENSHOT_WAIT_TIMEOUT_MS} 的整数毫秒），按默认 ${fallbackMs}ms 处理`
      );
    }
    return fallbackMs;
  }
  return parsed;
}

/**
 * 截图接口等新图的上限（毫秒），每次调用时读环境变量（不在模块加载时定死）：
 * - 本地会话：SCREENSHOT_WAIT_TIMEOUT_MS，默认 8000；
 * - 云端会话：REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS，默认 20000（云端到网关的下行链路慢，出新图要 12~23 秒）。
 * 两个都夹在 1000~60000 毫秒，非法时回落默认并 warn 一次。
 * 兼容性：旧机器端收到 request_screenshot 不会回报新图（FIX-D 已说明），云端会话最多多等 20 秒后照旧返回现有的图。
 */
export function resolveScreenshotWaitTimeoutMs(remote: boolean): number {
  return remote
    ? resolveScreenshotWaitEnvTimeoutMs('REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS', REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS)
    : resolveScreenshotWaitEnvTimeoutMs('SCREENSHOT_WAIT_TIMEOUT_MS', SCREENSHOT_WAIT_TIMEOUT_MS);
}

/** 等待是怎么结束的：woken = 机器回报了这个会话的新截图；timeout = 到上限；cancelled = 发请求出错 / 客户端断开 */
export type ScreenshotWaitResult = 'woken' | 'timeout' | 'cancelled';

interface Waiter {
  timer: NodeJS.Timeout;
  resolve: (result: ScreenshotWaitResult) => void;
  /** 从登记表里摘掉自己并清掉定时器；重复调用是空操作 */
  detach: () => void;
  /** 是否已经结束（摘除只能生效一次） */
  detached: boolean;
}

export class ScreenshotWaiterService {
  /** 按会话 id 分组的等待者；同一会话可以同时挂多个（并发请求都要被唤醒） */
  private readonly waiters = new Map<string, Set<Waiter>>();

  /**
   * 给一个会话登记一个等待者。返回的 promise 在「被 wake」和「到上限」先到为准时 resolve；
   * cancel() 让它立刻结束（发截图请求出错、客户端中途断开时用）。
   * 等待者无论从哪条路结束都会把自己摘干净，不会泄漏。
   */
  waitFor(
    sessionId: string,
    timeoutMs: number = SCREENSHOT_WAIT_TIMEOUT_MS
  ): { promise: Promise<ScreenshotWaitResult>; cancel: () => void } {
    let resolveWait!: (result: ScreenshotWaitResult) => void;
    const promise = new Promise<ScreenshotWaitResult>((resolve) => {
      resolveWait = resolve;
    });

    const waiter: Waiter = {
      timer: undefined as unknown as NodeJS.Timeout,
      resolve: resolveWait,
      detach: () => {
        if (waiter.detached) return;
        waiter.detached = true;
        clearTimeout(waiter.timer);
        const set = this.waiters.get(sessionId);
        if (set) {
          set.delete(waiter);
          if (set.size === 0) this.waiters.delete(sessionId);
        }
      },
      detached: false,
    };

    waiter.timer = setTimeout(() => {
      waiter.detach();
      waiter.resolve('timeout');
    }, timeoutMs);

    let set = this.waiters.get(sessionId);
    if (!set) {
      set = new Set();
      this.waiters.set(sessionId, set);
    }
    set.add(waiter);

    return {
      promise,
      cancel: () => {
        if (waiter.detached) return;
        waiter.detach();
        waiter.resolve('cancelled');
      },
    };
  }

  /** 这个会话的新截图到了：唤醒并摘掉它的全部等待者（没有等待者时是空操作） */
  wake(sessionId: string): void {
    const set = this.waiters.get(sessionId);
    if (!set) return;
    this.waiters.delete(sessionId);
    for (const waiter of set) {
      waiter.detach();
      waiter.resolve('woken');
    }
  }

  /** 还挂着的等待者数量（不带参数 = 全部会话；给测试和观测用） */
  pendingCount(sessionId?: string): number {
    if (sessionId !== undefined) {
      return this.waiters.get(sessionId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.waiters.values()) {
      total += set.size;
    }
    return total;
  }
}

export const screenshotWaiters = new ScreenshotWaiterService();
