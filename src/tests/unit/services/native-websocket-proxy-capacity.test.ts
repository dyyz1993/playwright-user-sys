/**
 * NativeWebSocketProxyService：apiKey 直连路径，建会话之后的失败收尾（issue #105）
 *
 * 连接数已满要在创建会话之前就拒绝（不建会话、不预扣点数）；
 * 建会话成功之后才失败的步骤（取不到机器信息、连不上机器代理）要把刚建的会话释放掉
 * （走和 socket 关闭相同的结算路径：handleSessionDisconnect → releaseSession）。
 * 以前这两种情况都是建完会话就直接返回 / 抛出，会话挂在 created 直到机器端的「从未接入超时」。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';

const mockFindByApiKey = vi.fn();
const mockCreateBrowserSession = vi.fn();
const mockHandleSessionDisconnect = vi.fn().mockResolvedValue(undefined);
const mockGetMachine = vi.fn(() => ({ ip: '127.0.0.1', proxy_port: 8082 }));
const mockProxyWs = vi.fn((_request, _socket, _head, _options, callback) => callback(null));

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
    getMachine: mockGetMachine,
  },
}));

vi.mock('http-proxy', () => ({
  default: {
    createProxyServer: () => ({
      ws: mockProxyWs,
      on: vi.fn(),
      close: vi.fn(),
    }),
  },
}));

vi.mock('../../../services/ws-heartbeat.js', () => ({
  startHeartbeat: vi.fn(() => ({ stop: vi.fn(), reset: vi.fn() })),
  WS_HEARTBEAT_TIMEOUT_MS: 60000,
}));

function makeSocket() {
  const socket = new EventEmitter() as unknown as EventEmitter & {
    write: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  };
  Object.assign(socket, { destroyed: false, writable: true });
  socket.write = vi.fn();
  socket.destroy = vi.fn();
  return socket;
}

function written(socket: { write: ReturnType<typeof vi.fn> }): string {
  return socket.write.mock.calls.map((call) => String(call[0])).join('\n');
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 30));
}

describe('apiKey 直连路径：满了先拒绝，建会话后失败要释放（issue #105）', () => {
  let service: { activeConnections: Set<string>; close: () => void };
  let mockServer: EventEmitter & { close: unknown };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockGetMachine.mockReturnValue({ ip: '127.0.0.1', proxy_port: 8082 });
    mockProxyWs.mockImplementation((_request, _socket, _head, _options, callback) => callback(null));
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
    // 用例里为了「填满」塞进去的假连接不经过 service.close() 的逐个清理
    service.activeConnections.clear();
    service.close();
  });

  function connectWithApiKey() {
    const socket = makeSocket();
    mockServer.emit('upgrade', { url: '/ws/connect?apiKey=valid-key', headers: {} }, socket, Buffer.alloc(0));
    return socket;
  }

  it('WC-01: 连接数已满时不创建会话（不选机器、不预扣点数），直接回 503 + Retry-After', async () => {
    for (let i = 0; i < 1000; i++) {
      service.activeConnections.add(`fill-${i}`);
    }

    const socket = connectWithApiKey();
    await flush();

    expect(mockCreateBrowserSession).not.toHaveBeenCalled();
    expect(written(socket)).toMatch(/^HTTP\/1\.1 503 [^\r\n]*\r\nRetry-After: 30\r\n/);
    expect(written(socket)).toContain('Max connections reached');
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  });

  it('WC-02: 建会话成功但取不到机器信息：会话被释放（结算 + 关浏览器），客户端收到 503', async () => {
    mockGetMachine.mockReturnValue(undefined);

    const socket = connectWithApiKey();
    await flush();

    expect(mockCreateBrowserSession).toHaveBeenCalledTimes(1);
    expect(mockHandleSessionDisconnect).toHaveBeenCalledTimes(1);
    expect(mockHandleSessionDisconnect).toHaveBeenCalledWith('sess-001', 1, 'machine-001');
    expect(written(socket)).toMatch(/^HTTP\/1\.1 503 /);
    expect(service.activeConnections.has('sess-001')).toBe(false);
  });

  it('WC-03: 建会话成功但连机器代理时抛错：会话同样被释放，客户端收到 503', async () => {
    mockProxyWs.mockImplementation(() => {
      throw new Error('connect ECONNREFUSED');
    });

    const socket = connectWithApiKey();
    await flush();

    expect(mockHandleSessionDisconnect).toHaveBeenCalledTimes(1);
    expect(mockHandleSessionDisconnect).toHaveBeenCalledWith('sess-001', 1, 'machine-001');
    expect(written(socket)).toMatch(/^HTTP\/1\.1 503 [^\r\n]*\r\nRetry-After: 30\r\n/);
    expect(service.activeConnections.has('sess-001')).toBe(false);
  });

  it('WC-04: 未满时行为不变：创建会话、登记连接、转发到机器代理，不写拒绝响应', async () => {
    const socket = connectWithApiKey();
    await flush();

    expect(mockCreateBrowserSession).toHaveBeenCalledTimes(1);
    expect(mockProxyWs).toHaveBeenCalledTimes(1);
    expect(mockProxyWs.mock.calls[0][3]).toEqual({
      target: 'ws://127.0.0.1:8082?sessionId=sess-001',
    });
    expect(service.activeConnections.has('sess-001')).toBe(true);
    expect(socket.write).not.toHaveBeenCalled();
    expect(mockHandleSessionDisconnect).not.toHaveBeenCalled();
  });
});
