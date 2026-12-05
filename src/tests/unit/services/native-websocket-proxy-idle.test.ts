/**
 * NativeWebSocketProxyService：apiKey 直连路径的连接收尾（issue #101）
 *
 * 心跳超时（60 秒没收到客户端 → 管理端的数据）只释放连接计数；socket 真正关闭（且计数还没释放）才结算会话。
 * 以前 apiKey 路径在心跳超时时就把会话结算掉、通知机器关浏览器，静默 60 秒的客户端会被断开。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';

const mockFindByApiKey = vi.fn();
const mockCreateBrowserSession = vi.fn();
const mockHandleSessionDisconnect = vi.fn().mockResolvedValue(undefined);

vi.mock('../../../models/user.model.js', () => ({
  UserModel: { findByApiKey: mockFindByApiKey },
}));

vi.mock('../../../services/session.service.js', () => ({
  createBrowserSession: mockCreateBrowserSession,
  handleSessionDisconnect: mockHandleSessionDisconnect,
}));

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: {
    findById: vi.fn().mockResolvedValue({ id: 'sess-001', user_id: 1, machine_id: 'machine-001' }),
  },
}));

vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: {
    getMachine: vi.fn(() => ({ ip: '127.0.0.1', proxy_port: 8082 })),
  },
}));

vi.mock('http-proxy', () => ({
  default: {
    createProxyServer: () => ({
      ws: vi.fn((_request, _socket, _head, _options, callback) => callback(null)),
      on: vi.fn(),
      close: vi.fn(),
    }),
  },
}));

/** 心跳不真跑 60 秒：记下超时回调，由用例手动触发 */
const mockStartHeartbeat = vi.fn();
vi.mock('../../../services/ws-heartbeat.js', () => ({
  startHeartbeat: mockStartHeartbeat,
  WS_HEARTBEAT_TIMEOUT_MS: 60000,
}));

function makeSocket() {
  const socket = new EventEmitter() as unknown as EventEmitter & {
    destroyed: boolean;
    writable: boolean;
    write: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  };
  socket.destroyed = false;
  socket.writable = true;
  socket.write = vi.fn();
  socket.destroy = vi.fn(() => {
    socket.destroyed = true;
  });
  return socket;
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 30));
}

describe('apiKey 直连路径：心跳超时只释放连接计数', () => {
  let service: { activeConnections: Set<string>; close: () => void };
  let mockServer: EventEmitter & { close: unknown };
  const STOP = { stop: vi.fn(), reset: vi.fn() };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockStartHeartbeat.mockReturnValue(STOP);
    mockFindByApiKey.mockResolvedValue({ id: 1, username: 'testuser' });
    mockCreateBrowserSession.mockResolvedValue({
      sessionId: 'sess-001',
      machineId: 'machine-001',
      browserWSEndpoint: 'ws://127.0.0.1:9222',
      directUrl: 'ws://127.0.0.1:8082?sessionId=sess-001',
      internalTargetUrl: 'ws://127.0.0.1:8082?sessionId=sess-001',
    });

    const mod = await import('../../../services/native-websocket-proxy.service.js');
    mockServer = Object.assign(new EventEmitter(), { close: vi.fn() });
    service = new mod.NativeWebSocketProxyService(mockServer as never) as never;
  });

  afterEach(() => {
    mockServer.removeAllListeners();
  });

  /** 用 apiKey 建一条连接，返回 (socket, 触发心跳超时的函数) */
  async function connectWithApiKey() {
    const socket = makeSocket();
    mockServer.emit('upgrade', { url: '/ws/connect?apiKey=valid-key', headers: {} }, socket, Buffer.alloc(0));
    await flush();

    expect(service.activeConnections.has('sess-001')).toBe(true);
    const triggerTimeout = () => {
      const onTimeout = mockStartHeartbeat.mock.calls[0][2] as () => void;
      onTimeout('sess-001');
    };
    return { socket, triggerTimeout };
  }

  it('WI-01: 心跳超时后不结算会话（不调 handleSessionDisconnect），只释放连接计数', async () => {
    const { triggerTimeout } = await connectWithApiKey();

    triggerTimeout();
    await flush();

    expect(mockHandleSessionDisconnect).not.toHaveBeenCalled();
    expect(service.activeConnections.has('sess-001')).toBe(false);
  });

  it('WI-02: 心跳超时不关 socket：客户端还连着（只是没发数据），由机器端按自己的空闲策略处理', async () => {
    const { socket, triggerTimeout } = await connectWithApiKey();

    triggerTimeout();
    await flush();

    expect(socket.destroy).not.toHaveBeenCalled();
    expect(socket.destroyed).toBe(false);
  });

  it('WI-03: 之后再收到一次超时回调也不会重复处理', async () => {
    const { triggerTimeout } = await connectWithApiKey();

    triggerTimeout();
    triggerTimeout();
    await flush();

    expect(mockHandleSessionDisconnect).not.toHaveBeenCalled();
  });

  it('WI-04: socket 真正关闭时的清理行为不变：结算会话一次（sessionId, userId, machineId）', async () => {
    const { socket } = await connectWithApiKey();

    socket.emit('close');
    await flush();

    expect(mockHandleSessionDisconnect).toHaveBeenCalledTimes(1);
    expect(mockHandleSessionDisconnect).toHaveBeenCalledWith('sess-001', 1, 'machine-001');
    expect(service.activeConnections.has('sess-001')).toBe(false);
  });

  it('WI-05: 心跳超时之后 socket 才关闭：不再由管理端结算（会话已交给机器端，和 sessionId 路径一致）', async () => {
    const { socket, triggerTimeout } = await connectWithApiKey();
    triggerTimeout();
    await flush();

    socket.emit('close');
    await flush();

    expect(mockHandleSessionDisconnect).not.toHaveBeenCalled();
  });

  it('WI-06: 创建会话时所有机器满员 / 都过载 → 拒绝升级回 503，不混成 500', async () => {
    for (const name of ['NoCapacityError', 'AllMachinesOverloadedError']) {
      vi.clearAllMocks();
      mockCreateBrowserSession.mockRejectedValue(
        Object.assign(new Error('所有机器并发已满'), { name, retryAfterMs: 30000 })
      );
      const socket = makeSocket();

      mockServer.emit('upgrade', { url: '/ws/connect?apiKey=valid-key', headers: {} }, socket, Buffer.alloc(0));
      await flush();

      expect(socket.write, name).toHaveBeenCalledWith(
        // 503 要带 Retry-After（秒）：客户端据此知道这是暂时不可用、多久后可以重试
        expect.stringMatching(/^HTTP\/1\.1 503 [^\r\n]*\r\nRetry-After: 30\r\n/)
      );
      expect(socket.write.mock.calls.some((call) => String(call[0]).includes('500'))).toBe(false);
      expect(mockHandleSessionDisconnect).not.toHaveBeenCalled();
    }
  });

  it('WI-07: 其它创建错误仍然回 500（不回归）', async () => {
    mockCreateBrowserSession.mockRejectedValue(new Error('启动浏览器实例失败'));
    const socket = makeSocket();

    mockServer.emit('upgrade', { url: '/ws/connect?apiKey=valid-key', headers: {} }, socket, Buffer.alloc(0));
    await flush();

    expect(socket.write).toHaveBeenCalledWith(expect.stringMatching(/^HTTP\/1\.1 500 /));
  });
});
