/**
 * 机器端 GrpcClient：sessionClosed 事件带原因时，上报给管理端的 session_status 里有 reason（#99 / #100）；
 * 没有原因时消息里没有这个键，其它状态（active / connected / disconnected）行为不变。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MachineMessage } from '@shared/types/grpc.js';

const mockBrowserService = vi.hoisted(() => ({
  on: vi.fn(),
  getSessionStartTime: vi.fn(),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('../../../../machine/grpc/system-info.js', () => ({
  getDiskSpace: vi.fn().mockResolvedValue(1000000),
  getDiskUsage: vi.fn().mockReturnValue(50),
  getCpuUsage: vi.fn().mockReturnValue(10),
  getMemoryUsage: vi.fn().mockReturnValue(20),
  getLocalIpAddress: vi.fn().mockReturnValue('127.0.0.1'),
}));

// 只测往 manager 写出去的消息：服务端 handler 和心跳定时器都不需要
vi.mock('../../../../machine/grpc/service-handlers.js', () => ({
  serviceImplementation: {},
}));

const mockCall = vi.hoisted(() => ({ write: vi.fn().mockReturnValue(true) }));
vi.mock('../../../../machine/grpc/connection-manager.js', () => ({
  ConnectionManager: class {
    isConnected = () => true;
    getCall = () => mockCall;
    setupStreamHandlers = vi.fn();
    setConnected = vi.fn();
    sendInitialHeartbeat = vi.fn();
    startHeartbeat = vi.fn();
    stopHeartbeat = vi.fn();
    // sessionClosed handler 会调用它补发心跳（实例数校正），断言状态消息用不到，桩掉即可
    requestHeartbeatSoon = vi.fn();
  },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type StatusHandler = (...args: unknown[]) => void;

/** browserService.on(event, handler) 注册的 handler（按事件名取） */
function registeredHandler(event: string): StatusHandler {
  const call = mockBrowserService.on.mock.calls.find(([name]) => name === event);
  if (!call) throw new Error(`GrpcClient 没有监听 ${event}`);
  return call[1] as StatusHandler;
}

function writtenStatus(): Record<string, unknown> {
  const message = mockCall.write.mock.calls.at(-1)?.[0] as MachineMessage;
  return message.session_status as unknown as Record<string, unknown>;
}

async function createClient() {
  mockBrowserService.on.mockClear();
  const { GrpcClient } = await import('../../../../machine/grpc/index.js');
  const client = new GrpcClient();
  // 构造时在内部新建的 proto 客户端会懒连接 localhost:50051，这里立刻关掉，不给它发任何东西
  (
    client as unknown as {
      client: { close: () => void };
    }
  ).client.close();
  return client;
}

describe('machine GrpcClient.sendSessionStatus 的 reason 字段（M3）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBrowserService.getSessionStartTime.mockReturnValue(undefined);
  });

  it('GC-01: 有原因时消息里带 reason', async () => {
    const client = await createClient();

    client.sendSessionStatus('sess-a', 'closed', 120, 'idle_timeout');

    expect(writtenStatus()).toEqual({
      session_id: 'sess-a',
      status: 'closed',
      duration: 120,
      reason: 'idle_timeout',
    });
    const message = mockCall.write.mock.calls[0]?.[0] as MachineMessage;
    expect(message.session_status?.session_id).toBe('sess-a');
  });

  it('GC-02: resource_pressure 原样带上', async () => {
    const client = await createClient();

    client.sendSessionStatus('sess-b', 'closed', 45, 'resource_pressure');

    expect(writtenStatus().reason).toBe('resource_pressure');
  });

  it('GC-03: 没有原因时消息里没有 reason 这个键', async () => {
    const client = await createClient();

    client.sendSessionStatus('sess-c', 'closed', 30);

    const status = writtenStatus();
    expect(status).toEqual({ session_id: 'sess-c', status: 'closed', duration: 30 });
    expect('reason' in status).toBe(false);
  });

  it('GC-04: sessionClosed 事件的第三个参数（原因）被转发；只有两个参数时不带 reason', async () => {
    const client = await createClient();
    const onSessionClosed = registeredHandler('sessionClosed');

    onSessionClosed('sess-d', 10, 'resource_pressure');
    expect(writtenStatus().reason).toBe('resource_pressure');
    expect(writtenStatus().duration).toBe(10);

    onSessionClosed('sess-e', 11);
    expect(writtenStatus()).toEqual({ session_id: 'sess-e', status: 'closed', duration: 11 });
  });

  it('GC-05: 其它状态（active / connected / disconnected）的监听照旧，不带 reason', async () => {
    await createClient();

    registeredHandler('sessionActivity')('sess-f', 60);
    expect(writtenStatus()).toEqual({ session_id: 'sess-f', status: 'active', duration: 60 });
    registeredHandler('sessionConnected')('sess-f');
    expect(writtenStatus()).toEqual({ session_id: 'sess-f', status: 'connected', duration: 0 });
    registeredHandler('sessionDisconnected')('sess-f', 60);
    expect(writtenStatus()).toEqual({ session_id: 'sess-f', status: 'disconnected', duration: 60 });
  });

  it('GC-06: closed + duration 0 且拿不到开始时间时，带上原因也不会把 reason 弄丢', async () => {
    const client = await createClient();

    client.sendSessionStatus('sess-g', 'closed', 0, 'idle_timeout');

    expect(writtenStatus()).toEqual({
      session_id: 'sess-g',
      status: 'closed',
      duration: 0,
      reason: 'idle_timeout',
    });
  });

  it('GC-07: 未连接到管理端时不发送', async () => {
    const client = await createClient();
    const internal = client as unknown as { connectionManager: { isConnected: () => boolean } };
    internal.connectionManager.isConnected = () => false;

    client.sendSessionStatus('sess-h', 'closed', 5, 'idle_timeout');

    expect(mockCall.write).not.toHaveBeenCalled();
  });
});
