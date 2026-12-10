/**
 * 远程会话保活定时器（PR-1）单元测试。
 * fake timers：起 / 停 / ping 失败触发断线处理 / 会话结束必须清定时器防泄漏。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  startRemoteKeepalive,
  stopRemoteKeepalive,
  stopAllRemoteKeepalives,
  isRemoteKeepaliveActive,
  DEFAULT_REMOTE_KEEPALIVE_PING_MS,
} from '../../../../machine/remote-browser/keepalive.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

function makeBrowser(options: { failAfter?: number } = {}) {
  let calls = 0;
  const send = vi.fn(async (command: string) => {
    if (command !== 'Browser.getVersion') throw new Error('unexpected command');
    calls += 1;
    if (options.failAfter !== undefined && calls > options.failAfter) {
      throw new Error('connection closed');
    }
    return { product: 'Chrome' };
  });
  const detach = vi.fn(async () => {});
  const createCDPSession = vi.fn(async () => ({ send, detach }));
  return { browser: { target: vi.fn(() => ({ createCDPSession })) }, send, detach, createCDPSession };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  stopAllRemoteKeepalives();
});

afterEach(() => {
  stopAllRemoteKeepalives();
  vi.useRealTimers();
});

describe('startRemoteKeepalive', () => {
  it('K-01: 默认 45 秒一跳，经 CDP 发 Browser.getVersion 后 detach', async () => {
    const { browser, send, detach, createCDPSession } = makeBrowser();
    startRemoteKeepalive('s1', browser, { onDown: () => {} });

    expect(isRemoteKeepaliveActive('s1')).toBe(true);
    await vi.advanceTimersByTimeAsync(DEFAULT_REMOTE_KEEPALIVE_PING_MS - 1);
    expect(send).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledWith('Browser.getVersion');
    expect(detach).toHaveBeenCalledTimes(1);
    expect(createCDPSession).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('K-02: 自定义 intervalMs 生效', async () => {
    const { browser, send } = makeBrowser();
    startRemoteKeepalive('s1', browser, { intervalMs: 5_000, onDown: () => {} });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('K-03: stopRemoteKeepalive 清定时器，之后不再 ping（防泄漏）', async () => {
    const { browser, send } = makeBrowser();
    startRemoteKeepalive('s1', browser, { onDown: () => {} });
    const timersBefore = vi.getTimerCount();

    stopRemoteKeepalive('s1');
    expect(isRemoteKeepaliveActive('s1')).toBe(false);
    expect(vi.getTimerCount()).toBe(timersBefore - 1);

    await vi.advanceTimersByTimeAsync(DEFAULT_REMOTE_KEEPALIVE_PING_MS * 2);
    expect(send).not.toHaveBeenCalled();
  });

  it('K-04: 重复 start 同一会话替换旧定时器，不会双份 ping', async () => {
    const { browser, send } = makeBrowser();
    startRemoteKeepalive('s1', browser, { intervalMs: 1_000, onDown: () => {} });
    startRemoteKeepalive('s1', browser, { intervalMs: 1_000, onDown: () => {} });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('K-05: ping 失败 → 停定时器并触发 onDown（按断线处理）', async () => {
    const { browser, send } = makeBrowser({ failAfter: 0 });
    const onDown = vi.fn();
    startRemoteKeepalive('s1', browser, { onDown });

    await vi.advanceTimersByTimeAsync(DEFAULT_REMOTE_KEEPALIVE_PING_MS);

    expect(send).toHaveBeenCalledTimes(1);
    expect(onDown).toHaveBeenCalledTimes(1);
    expect(onDown).toHaveBeenCalledWith('s1');
    expect(isRemoteKeepaliveActive('s1')).toBe(false);

    await vi.advanceTimersByTimeAsync(DEFAULT_REMOTE_KEEPALIVE_PING_MS * 2);
    expect(onDown).toHaveBeenCalledTimes(1); // 只触发一次
  });

  it('K-06: onDown 抛错被接住（记 error，不再往上炸）', async () => {
    const { browser } = makeBrowser({ failAfter: 0 });
    const onDown = vi.fn(async () => {
      throw new Error('close failed');
    });
    startRemoteKeepalive('s1', browser, { onDown });

    await vi.advanceTimersByTimeAsync(DEFAULT_REMOTE_KEEPALIVE_PING_MS);

    expect(onDown).toHaveBeenCalledTimes(1);
    expect(mockLogger.error).toHaveBeenCalled();
  });

  it('K-07: stop 后在途的 ping 失败不再触发 onDown', async () => {
    const { browser, createCDPSession } = makeBrowser({ failAfter: 0 });
    // 让 createCDPSession 慢一拍，制造「stop 发生在 ping 在途时」的窗口
    createCDPSession.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                send: async () => {
                  throw new Error('closed');
                },
                detach: async () => {},
              }),
            100
          )
        )
    );
    const onDown = vi.fn();
    startRemoteKeepalive('s1', browser, { onDown });

    await vi.advanceTimersByTimeAsync(DEFAULT_REMOTE_KEEPALIVE_PING_MS);
    // ping 在途（100ms 后才失败），此刻 stop
    stopRemoteKeepalive('s1');
    await vi.advanceTimersByTimeAsync(200);

    expect(onDown).not.toHaveBeenCalled();
  });

  it('K-08: stopAllRemoteKeepalives 清掉所有会话的定时器', async () => {
    const b1 = makeBrowser();
    const b2 = makeBrowser();
    startRemoteKeepalive('s1', b1.browser, { onDown: () => {} });
    startRemoteKeepalive('s2', b2.browser, { onDown: () => {} });

    stopAllRemoteKeepalives();

    expect(isRemoteKeepaliveActive('s1')).toBe(false);
    expect(isRemoteKeepaliveActive('s2')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
