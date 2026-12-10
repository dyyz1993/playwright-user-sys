/**
 * 等待「某个会话的新截图」的小组件（管理端截图接口用）。
 *
 * 背景：GET /api/sessions/:id/screenshot 发完 request_screenshot 后原先固定 sleep 3 秒就去读库，
 * 但云端会话的机器端截图要 3.6~6.6 秒才回报（2026-12-10 实测），接口一直返回启动时的空白页。
 * 现在改成：发请求前先在这里登记等待，机器回报 session_screenshot（handleSessionScreenshot 落库成功后）
 * 唤醒等待者；截图失败（session_screenshot_failed）也唤醒。等待和上限先到为准，之后照旧返回会话上现有的图。
 */

/** 等待新截图的上限（毫秒）。实测云端会话从收到请求到存下新图要 3.6~6.6 秒（各构建两轮），
 * 8 秒 = 最慢实测 + 余量；截图一直不回来时请求最多挂这么久，随后照旧返回现有的图。 */
export const SCREENSHOT_WAIT_TIMEOUT_MS = 8000;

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
