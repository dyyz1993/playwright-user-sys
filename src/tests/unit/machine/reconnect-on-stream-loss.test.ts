/**
 * 与管理端的 gRPC 流断开时，机器端应重连而不是退出（issue #86）。
 *
 * 流断开时 ConnectionManager 调 onReconnectNeeded，GrpcClient 的实现是 emit('error')。
 * 以前没有监听器，这会变成未捕获异常，被 server.ts 里更早注册的进程级兜底 exit(1) 接住，
 * 机器端一退，上面所有会话的浏览器都被带走。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

const mockConnect = vi.fn();
const mockRegister = vi.fn();
const mockProxyStop = vi.fn().mockResolvedValue(undefined);

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../../machine/proxy.service.js', () => ({
  ProxyService: class {
    stop = mockProxyStop;
  },
}));

vi.mock('../../../machine/health.service.js', () => ({
  startHealthServer: vi.fn(),
  stopHealthServer: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../machine/grpc/index.js', () => ({
  startGrpcServer: vi.fn(),
  setGrpcServerConfig: vi.fn(),
  GrpcClient: class extends EventEmitter {
    connect = mockConnect;
    register = mockRegister;
  },
}));

vi.mock('../../../machine/browser.service.js', () => ({
  browserService: { on: vi.fn(), closeAllBrowsers: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../../../machine/services/file.service.js', () => ({
  fileService: {},
}));

import { MachineServer, MachineState } from '../../../machine/app.js';

type Internals = {
  grpcClient: EventEmitter;
  state: MachineState;
  reconnectTimer: NodeJS.Timeout | null;
  reconnectInProgress: boolean;
  handleUncaughtException: (error: Error) => void;
};

function makeServer(): { server: MachineServer; internals: Internals; client: EventEmitter } {
  const server = new MachineServer({ machineId: 'reconnect-test' } as never);
  const internals = server as unknown as Internals;
  // 构造出来的实例是 STOPPED；运行中才会处理断线
  internals.state = MachineState.RUNNING;
  return { server, internals, client: internals.grpcClient };
}

describe('机器端：与管理端的流断开时重连而不是退出', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockConnect.mockReset();
    mockConnect.mockResolvedValue(undefined);
    mockRegister.mockReset();
    mockProxyStop.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('RC-01: GrpcClient 发出 error 不抛出，1 秒后重连一次并回到运行中', async () => {
    const { internals, client } = makeServer();

    expect(() => client.emit('error', new Error('UNAVAILABLE'))).not.toThrow();
    expect(internals.state).toBe(MachineState.RECONNECTING);
    expect(mockConnect).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);

    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(internals.state).toBe(MachineState.RUNNING);
    expect(internals.reconnectTimer).toBeNull();
    expect(internals.reconnectInProgress).toBe(false);
  });

  it('RC-02: 断线期间看门狗每 30 秒重复触发，只保留一轮重连', async () => {
    const { client } = makeServer();

    client.emit('error', new Error('UNAVAILABLE'));
    await vi.advanceTimersByTimeAsync(500);
    client.emit('error', new Error('UNAVAILABLE'));
    client.emit('error', new Error('UNAVAILABLE'));
    await vi.advanceTimersByTimeAsync(500);

    expect(mockConnect).toHaveBeenCalledTimes(1);
  });

  it('RC-03: 上一轮重连还没成功时再次收到 error，不另起一轮', async () => {
    const { client } = makeServer();
    mockConnect.mockReturnValueOnce(new Promise<void>(() => {})); // 第一次重连一直挂着

    client.emit('error', new Error('UNAVAILABLE'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockConnect).toHaveBeenCalledTimes(1);

    client.emit('error', new Error('UNAVAILABLE'));
    await vi.advanceTimersByTimeAsync(5000);

    expect(mockConnect).toHaveBeenCalledTimes(1);
  });

  it('RC-04: 已停止的机器端收到 error 不安排重连', async () => {
    const { internals, client } = makeServer();
    internals.state = MachineState.STOPPED;

    client.emit('error', new Error('UNAVAILABLE'));
    await vi.advanceTimersByTimeAsync(5000);

    expect(mockConnect).not.toHaveBeenCalled();
    expect(internals.reconnectTimer).toBeNull();
  });

  it('RC-05: 重连成功后再次断线，会重新安排重连', async () => {
    const { internals, client } = makeServer();

    client.emit('error', new Error('UNAVAILABLE'));
    await vi.advanceTimersByTimeAsync(1000);
    client.emit('error', new Error('UNAVAILABLE'));
    await vi.advanceTimersByTimeAsync(1000);

    expect(mockConnect).toHaveBeenCalledTimes(2);
    expect(internals.state).toBe(MachineState.RUNNING);
  });

  it('RC-06: 其它路径冒出来的未捕获 gRPC 错误走同一个重连入口，不退出进程', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const { internals } = makeServer();

    internals.handleUncaughtException(new Error('UNAVAILABLE: Connection dropped'));
    await vi.advanceTimersByTimeAsync(1000);

    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(mockProxyStop).not.toHaveBeenCalled();
  });

  it('RC-07: 与连接无关的未捕获异常仍然停止服务并退出', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const { internals } = makeServer();

    internals.handleUncaughtException(new Error('something is really broken'));
    await vi.advanceTimersByTimeAsync(0);

    expect(mockConnect).not.toHaveBeenCalled();
    expect(mockProxyStop).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
