/**
 * 在 vitest 主进程（globalSetup）里加载应用模块时用。
 *
 * 应用的 logger 在模块加载时就会 setTimeout 安排下一次日志轮转，这是个会挡住进程退出的计时器；
 * globalSetup 跑在 vitest 主进程，不清掉的话每次跑完都要等 teardown 超时（10 秒）才能退出。
 * 这里记下加载期间新建的计时器，用完统一清掉。只在测试 setup 里用。
 */
export async function loadAppModules<T>(load: () => Promise<T>): Promise<T> {
  const timers = new Set<NodeJS.Timeout>();
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;

  globalThis.setTimeout = ((handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]) => {
    const timer = originalSetTimeout(handler, timeout, ...args);
    timers.add(timer);
    return timer;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer: NodeJS.Timeout | string | number | undefined) => {
    if (timer !== undefined) {
      timers.delete(timer as NodeJS.Timeout);
    }
    originalClearTimeout(timer);
  }) as unknown as typeof clearTimeout;

  try {
    return await load();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    for (const timer of timers) {
      originalClearTimeout(timer);
    }
    timers.clear();
  }
}
