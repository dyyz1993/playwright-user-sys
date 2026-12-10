import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ScreenshotWaiterService,
  SCREENSHOT_WAIT_TIMEOUT_MS,
  REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS,
  resolveScreenshotWaitTimeoutMs,
} from '../../../services/screenshot-waiter.service.js';

describe('ScreenshotWaiterService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('登记后被 wake：立刻以 woken 结束，等待者摘干净', async () => {
    const waiters = new ScreenshotWaiterService();
    const wait = waiters.waitFor('sess-1');
    expect(waiters.pendingCount()).toBe(1);

    const startedAt = Date.now();
    setTimeout(() => waiters.wake('sess-1'), 20);

    const result = await wait.promise;
    expect(result).toBe('woken');
    expect(Date.now() - startedAt).toBeLessThan(SCREENSHOT_WAIT_TIMEOUT_MS);
    expect(waiters.pendingCount()).toBe(0);
    expect(waiters.pendingCount('sess-1')).toBe(0);
  });

  it('到上限后以 timeout 结束（默认上限是命名的常量 8000ms）', async () => {
    vi.useFakeTimers();
    const waiters = new ScreenshotWaiterService();
    expect(SCREENSHOT_WAIT_TIMEOUT_MS).toBe(8000);

    const wait = waiters.waitFor('sess-1');
    let settled: string | undefined;
    wait.promise.then((result) => {
      settled = result;
    });

    await vi.advanceTimersByTimeAsync(SCREENSHOT_WAIT_TIMEOUT_MS - 1);
    expect(settled).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe('timeout');
    expect(waiters.pendingCount()).toBe(0);
  });

  it('waitFor 可以带自定义上限（超时以先到为准）', async () => {
    vi.useFakeTimers();
    const waiters = new ScreenshotWaiterService();
    const wait = waiters.waitFor('sess-1', 100);

    let settled: string | undefined;
    wait.promise.then((result) => {
      settled = result;
    });

    await vi.advanceTimersByTimeAsync(99);
    expect(settled).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe('timeout');
    expect(waiters.pendingCount()).toBe(0);
  });

  it('同一个会话的两个并发等待者都被一次 wake 唤醒', async () => {
    const waiters = new ScreenshotWaiterService();
    const wait1 = waiters.waitFor('sess-1');
    const wait2 = waiters.waitFor('sess-1');
    expect(waiters.pendingCount('sess-1')).toBe(2);

    setTimeout(() => waiters.wake('sess-1'), 20);

    const [r1, r2] = await Promise.all([wait1.promise, wait2.promise]);
    expect(r1).toBe('woken');
    expect(r2).toBe('woken');
    expect(waiters.pendingCount()).toBe(0);
  });

  it('别的会话的 wake 不会唤醒这个会话', async () => {
    const waiters = new ScreenshotWaiterService();
    const wait = waiters.waitFor('sess-1', 200);

    setTimeout(() => waiters.wake('sess-other'), 20);

    const result = await wait.promise;
    expect(result).toBe('timeout');
    expect(waiters.pendingCount('sess-1')).toBe(0);
    expect(waiters.pendingCount()).toBe(0);
  });

  it('cancel（发请求出错 / 客户端断开）：立刻以 cancelled 结束，不残留', async () => {
    const waiters = new ScreenshotWaiterService();
    const wait = waiters.waitFor('sess-1');

    const startedAt = Date.now();
    wait.cancel();

    const result = await wait.promise;
    expect(result).toBe('cancelled');
    expect(Date.now() - startedAt).toBeLessThan(50);
    expect(waiters.pendingCount()).toBe(0);
  });

  it('cancel 在已经结束后再调用是空操作（正常返回后 raw close 再触发一次无害）', async () => {
    const waiters = new ScreenshotWaiterService();
    const wait = waiters.waitFor('sess-1');
    waiters.wake('sess-1');
    await wait.promise;

    expect(() => wait.cancel()).not.toThrow();
    expect(waiters.pendingCount()).toBe(0);
  });

  it('wake 没有等待者的会话是空操作', () => {
    const waiters = new ScreenshotWaiterService();
    expect(() => waiters.wake('no-such-session')).not.toThrow();
    expect(waiters.pendingCount()).toBe(0);
  });
});

describe('resolveScreenshotWaitTimeoutMs —— 本地 / 云端两档等待上限（PR-4）', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('没设环境变量：本地默认 8000、云端默认 20000', () => {
    vi.stubEnv('SCREENSHOT_WAIT_TIMEOUT_MS', '');
    vi.stubEnv('REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS', '');
    expect(SCREENSHOT_WAIT_TIMEOUT_MS).toBe(8000);
    expect(REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS).toBe(20000);
    expect(resolveScreenshotWaitTimeoutMs(false)).toBe(8000);
    expect(resolveScreenshotWaitTimeoutMs(true)).toBe(20000);
  });

  it('环境变量的合法值生效（调用时读取，不是模块加载时定死）', () => {
    vi.stubEnv('SCREENSHOT_WAIT_TIMEOUT_MS', '3000');
    vi.stubEnv('REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS', '30000');
    expect(resolveScreenshotWaitTimeoutMs(false)).toBe(3000);
    expect(resolveScreenshotWaitTimeoutMs(true)).toBe(30000);

    // 夹在 1000~60000：边界值原样生效
    vi.stubEnv('SCREENSHOT_WAIT_TIMEOUT_MS', '1000');
    vi.stubEnv('REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS', '60000');
    expect(resolveScreenshotWaitTimeoutMs(false)).toBe(1000);
    expect(resolveScreenshotWaitTimeoutMs(true)).toBe(60000);
  });

  it('本地会话的非法值回落本地上限默认值：越界 / 非整数 / 非数字 / 空串', () => {
    for (const invalid of ['500', '70000', 'abc', '2500.5', '']) {
      vi.stubEnv('SCREENSHOT_WAIT_TIMEOUT_MS', invalid);
      expect(resolveScreenshotWaitTimeoutMs(false)).toBe(8000);
    }
  });

  it('云端会话的非法值回落云端上限默认值：越界 / 非整数 / 非数字 / 空串', () => {
    for (const invalid of ['999', '60001', 'abc', '20000.5', '']) {
      vi.stubEnv('REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS', invalid);
      expect(resolveScreenshotWaitTimeoutMs(true)).toBe(20000);
    }
  });

  it('两个变量互不影响：只设云端变量时本地仍走自己的那一档', () => {
    vi.stubEnv('REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS', '30000');
    expect(resolveScreenshotWaitTimeoutMs(false)).toBe(8000);
    expect(resolveScreenshotWaitTimeoutMs(true)).toBe(30000);
  });
});
