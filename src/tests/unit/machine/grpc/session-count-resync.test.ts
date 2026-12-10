/**
 * FIX-A：会话真正关闭（活跃浏览器数减少）后，机器端立即补一条心跳（去抖约 200ms），
 * 让管理端马上把实例计数校正回来，不用等下一个心跳周期——期间「释放完马上再建」会被误拒。
 *
 * 背景：释放路径是管理端先结算落库（实例数 −1）再让机器关浏览器；机器在收到关闭请求之前
 * 发出的心跳可能在结算之后才被处理（上报 1、库里 0），把实例数写回旧值。
 *
 * 只补减少不补增加：会话从创建那一刻起管理端就在库里算着它（建会话事务里 instance_count +1）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ConnectionManager } from '@machine/grpc/connection-manager.js';
import type { MachineMessage } from '@shared/types/grpc.js';

vi.mock('@machine/grpc/system-info.js', () => ({
  getCpuUsage: vi.fn().mockReturnValue(10),
  getCpuUsages: vi.fn().mockReturnValue({ cpu: 10, hostCpu: 10 }),
  getMemoryUsage: vi.fn().mockReturnValue(20),
  getDiskUsage: vi.fn().mockResolvedValue(50),
  getDiskSpace: vi.fn().mockResolvedValue(1000000),
  getLocalIpAddress: vi.fn().mockReturnValue('127.0.0.1'),
}));

vi.mock('@machine/health.service.js', () => ({ setGrpcConnected: vi.fn() }));

const mockBrowserService = vi.hoisted(() => ({
  on: vi.fn(),
  getSessionStartTime: vi.fn(),
  getActiveSessions: vi.fn().mockReturnValue(3),
  sessionKeys: vi.fn().mockReturnValue(['s-1', 's-2', 's-3']),
  sessionLastActivity: vi.fn().mockReturnValue([1000, 2000, 0]),
  closeBrowser: vi.fn().mockResolvedValue(true),
  closeAllBrowsers: vi.fn().mockResolvedValue(undefined),
  takeScreenshot: vi.fn().mockResolvedValue('/screenshots/a.jpeg'),
}));

vi.mock('@machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type MockCall = {
  write: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
};

function makeMockCall(): MockCall {
  return {
    write: vi.fn().mockReturnValue(true),
    on: vi.fn(),
    cancel: vi.fn(),
    end: vi.fn(),
  };
}

function asCall(mockCall: MockCall): Parameters<ConnectionManager['setCall']>[0] {
  return mockCall as unknown as Parameters<ConnectionManager['setCall']>[0];
}

/** write 出去的消息里带 heartbeat 的那些（session_status 等其它消息不算） */
function writtenHeartbeats(mockCall: MockCall): Array<Record<string, unknown>> {
  return mockCall.write.mock.calls
    .map((c) => c[0] as MachineMessage)
    .filter((m) => m && typeof m === 'object' && 'heartbeat' in m)
    .map((m) => m.heartbeat as unknown as Record<string, unknown>);
}

describe('ConnectionManager.requestHeartbeatSoon（补发心跳）', () => {
  let onDisconnected: ReturnType<typeof vi.fn>;
  let onReconnectNeeded: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockBrowserService.getActiveSessions.mockReturnValue(3);
    mockBrowserService.sessionKeys.mockReturnValue(['s-1', 's-2', 's-3']);
    onDisconnected = vi.fn();
    onReconnectNeeded = vi.fn();
  });

  it('RS-01: 到点后走既有 sendHeartbeat 补恰好一条，active_sessions 是减少之后的值', async () => {
    vi.useFakeTimers();
    try {
      const cm = new ConnectionManager('machine-001', onDisconnected, onReconnectNeeded);
      const mockCall = makeMockCall();
      cm.setConnected(true);
      cm.setCall(asCall(mockCall));

      // 模拟会话已从会话表移除：活跃数 3 → 2
      mockBrowserService.getActiveSessions.mockReturnValue(2);
      mockBrowserService.sessionKeys.mockReturnValue(['s-1', 's-2']);

      cm.requestHeartbeatSoon('session_closed:s-3');

      // 去抖窗口内还没有写
      expect(mockCall.write).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(200);

      const beats = writtenHeartbeats(mockCall);
      expect(beats).toHaveLength(1);
      expect(beats[0].active_sessions).toBe(2);
      expect(beats[0].active_session_ids).toEqual(['s-1', 's-2']);
      // 走的是既有 sendHeartbeat：磁盘统计等字段照带
      expect(beats[0].disk_usage).toBe(50);
      expect(beats[0].cpu_usage).toBe(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('RS-02: 去抖窗口内连续关闭 3 个会话只补一条，之后也不再补', async () => {
    vi.useFakeTimers();
    try {
      const cm = new ConnectionManager('machine-001', onDisconnected, onReconnectNeeded);
      const mockCall = makeMockCall();
      cm.setConnected(true);
      cm.setCall(asCall(mockCall));

      cm.requestHeartbeatSoon('session_closed:a');
      await vi.advanceTimersByTimeAsync(50);
      cm.requestHeartbeatSoon('session_closed:b');
      cm.requestHeartbeatSoon('session_closed:c');

      await vi.advanceTimersByTimeAsync(150);
      expect(writtenHeartbeats(mockCall)).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1000);
      expect(writtenHeartbeats(mockCall)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('RS-03: 未连接或没有 call 时不抛错、不写、不留定时器', async () => {
    vi.useFakeTimers();
    try {
      const cm = new ConnectionManager('machine-001', onDisconnected, onReconnectNeeded);
      const mockCall = makeMockCall();
      cm.setCall(asCall(mockCall));

      const before = vi.getTimerCount();

      // 有 call 但未连接
      expect(() => cm.requestHeartbeatSoon('session_closed:a')).not.toThrow();
      expect(vi.getTimerCount()).toBe(before);

      // 已连接但没有 call（新实例，从未 setCall）
      const noCall = new ConnectionManager('machine-001', onDisconnected, onReconnectNeeded);
      noCall.setConnected(true);
      expect(() => noCall.requestHeartbeatSoon('session_closed:a')).not.toThrow();
      expect(vi.getTimerCount()).toBe(before);

      await vi.advanceTimersByTimeAsync(1000);
      expect(mockCall.write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('RS-04: 有没到点的补发定时器时流断开（end）→ 定时器被清掉，之后即使重连标记也不再往流里写', async () => {
    vi.useFakeTimers();
    try {
      const cm = new ConnectionManager('machine-001', onDisconnected, onReconnectNeeded);
      const handlers: Record<string, () => void> = {};
      const mockCall = makeMockCall();
      mockCall.on = vi.fn((event: string, handler: () => void) => {
        handlers[event] = handler;
      });
      cm.setupStreamHandlers(asCall(mockCall));
      cm.setConnected(true);

      cm.requestHeartbeatSoon('session_closed:a');
      const withPending = vi.getTimerCount();

      expect(handlers['end']).toBeDefined();
      const endHandler = handlers['end'];
      if (endHandler) endHandler();

      // 补发定时器被清掉（onDisconnected / onReconnectNeeded 是 vi.fn，不新增定时器）
      expect(vi.getTimerCount()).toBe(withPending - 1);

      // 就算之后又被标记为已连接，也不该再往（可能已死的）旧流里写
      cm.setConnected(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(mockCall.write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('RS-05: stopHeartbeat 清掉没到点的补发定时器', async () => {
    vi.useFakeTimers();
    try {
      const cm = new ConnectionManager('machine-001', onDisconnected, onReconnectNeeded);
      const mockCall = makeMockCall();
      cm.setConnected(true);
      cm.setCall(asCall(mockCall));

      cm.requestHeartbeatSoon('session_closed:a');
      const withPending = vi.getTimerCount();

      cm.stopHeartbeat();
      expect(vi.getTimerCount()).toBe(withPending - 1);

      cm.setConnected(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(mockCall.write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('RS-06: 原有定时心跳行为不变：30 秒周期照发，补发没有挤掉周期', async () => {
    vi.useFakeTimers();
    try {
      const cm = new ConnectionManager('machine-001', onDisconnected, onReconnectNeeded);
      const handlers: Record<string, () => void> = {};
      const mockCall = makeMockCall();
      mockCall.on = vi.fn((event: string, handler: () => void) => {
        handlers[event] = handler;
      });
      cm.setupStreamHandlers(asCall(mockCall));
      cm.setConnected(true);
      cm.startHeartbeat();

      cm.requestHeartbeatSoon('session_closed:a');
      await vi.advanceTimersByTimeAsync(200);
      expect(writtenHeartbeats(mockCall)).toHaveLength(1);

      // 走到 30 秒周期 tick：周期心跳照发
      await vi.advanceTimersByTimeAsync(29800);
      const beats = writtenHeartbeats(mockCall);
      expect(beats).toHaveLength(2);
      expect(beats[1].active_sessions).toBe(3);

      cm.stopHeartbeat();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('GrpcClient 的 sessionClosed 挂接（真实 ConnectionManager）', () => {
  /** browserService.on(event, handler) 注册的 handler（按事件名取） */
  function registeredHandler(event: string): (...args: unknown[]) => void {
    const call = mockBrowserService.on.mock.calls.find(([name]) => name === event);
    if (!call) throw new Error(`GrpcClient 没有监听 ${event}`);
    return call[1] as (...args: unknown[]) => void;
  }

  async function createClient() {
    mockBrowserService.on.mockClear();
    const { GrpcClient } = await import('@machine/grpc/index.js');
    const client = new GrpcClient();
    // 构造时在内部新建的 proto 客户端会懒连接，这里立刻关掉，不给它发任何东西
    (client as unknown as { client: { close: () => void } }).client.close();
    return client;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockBrowserService.getActiveSessions.mockReturnValue(3);
    mockBrowserService.sessionKeys.mockReturnValue(['s-1', 's-2', 's-3']);
    mockBrowserService.getSessionStartTime.mockReturnValue(undefined);
  });

  it('RS-07: sessionClosed 之后，在去抖窗口内往流里写了恰好一条心跳，active_sessions 是减少之后的值', async () => {
    const client = await createClient();
    const cm = (client as unknown as { connectionManager: ConnectionManager }).connectionManager;
    const mockCall = makeMockCall();
    cm.setConnected(true);
    cm.setCall(asCall(mockCall));

    // 会话真正从会话表移除（performCloseBrowser 在 sessions.delete 之后才 emit sessionClosed）
    mockBrowserService.getActiveSessions.mockReturnValue(2);
    mockBrowserService.sessionKeys.mockReturnValue(['s-1', 's-2']);

    vi.useFakeTimers();
    try {
      registeredHandler('sessionClosed')('s-3', 30);

      // 去抖窗口内还没有心跳写出去
      expect(writtenHeartbeats(mockCall)).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(200);

      const beats = writtenHeartbeats(mockCall);
      expect(beats).toHaveLength(1);
      expect(beats[0].active_sessions).toBe(2);
      expect(beats[0].active_session_ids).toEqual(['s-1', 's-2']);
      expect((mockCall.write.mock.calls[0][0] as MachineMessage).session_status).toMatchObject({
        session_id: 's-3',
        status: 'closed',
        duration: 30,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('RS-08: 主动回收的 closed（带 reason）同样补一条', async () => {
    const client = await createClient();
    const cm = (client as unknown as { connectionManager: ConnectionManager }).connectionManager;
    const mockCall = makeMockCall();
    cm.setConnected(true);
    cm.setCall(asCall(mockCall));

    mockBrowserService.getActiveSessions.mockReturnValue(0);
    mockBrowserService.sessionKeys.mockReturnValue([]);

    vi.useFakeTimers();
    try {
      registeredHandler('sessionClosed')('s-3', 10, 'idle_timeout');

      await vi.advanceTimersByTimeAsync(200);

      const beats = writtenHeartbeats(mockCall);
      expect(beats).toHaveLength(1);
      expect(beats[0].active_sessions).toBe(0);
      expect(beats[0].active_session_ids).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('RS-09: 只补减少——sessionDisconnected / sessionConnected / sessionActivity 都不补心跳', async () => {
    const client = await createClient();
    const cm = (client as unknown as { connectionManager: ConnectionManager }).connectionManager;
    const mockCall = makeMockCall();
    cm.setConnected(true);
    cm.setCall(asCall(mockCall));

    vi.useFakeTimers();
    try {
      registeredHandler('sessionDisconnected')('s-3', 30);
      registeredHandler('sessionConnected')('s-4');
      registeredHandler('sessionActivity')('s-4', 10);

      await vi.advanceTimersByTimeAsync(1000);
      expect(writtenHeartbeats(mockCall)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('RS-10: 未连接时 sessionClosed 不抛错、也不写心跳', async () => {
    const client = await createClient();
    const cm = (client as unknown as { connectionManager: ConnectionManager }).connectionManager;
    const mockCall = makeMockCall();
    cm.setCall(asCall(mockCall));

    vi.useFakeTimers();
    try {
      expect(() => registeredHandler('sessionClosed')('s-3', 30)).not.toThrow();
      await vi.advanceTimersByTimeAsync(1000);
      expect(mockCall.write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
