/**
 * 机器端：原始 CDP 代理连接上的「活动」= 客户端 → 浏览器方向出现了 WebSocket 数据帧（#99）
 * 以前这条路径上有一个每秒无条件刷新活动时间的定时器，连着但不发消息的会话永远不会被回收。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import type { IncomingMessage } from 'http';

const mockSessionManager = vi.hoisted(() => ({
  handleConnection: vi.fn(),
  updateActivity: vi.fn(),
  handleDisconnection: vi.fn(),
  getPort: vi.fn().mockReturnValue(9333),
  getPath: vi.fn().mockReturnValue('/devtools/browser/abc'),
  // 本地会话：SessionInfo 在 Map 里且没有 remote 字段（远程会话的透传用例在 remote-browser/ 下）
  getSession: vi.fn().mockReturnValue({ port: 9333, path: '/devtools/browser/abc' }),
}));

vi.mock('../../../machine/browser.service.js', () => ({
  sessionManager: mockSessionManager,
  browserService: mockSessionManager,
}));

const mockProxy = vi.hoisted(() => ({ on: vi.fn(), ws: vi.fn(), web: vi.fn() }));
vi.mock('http-proxy', () => ({
  default: { createProxyServer: vi.fn(() => mockProxy) },
  createProxyServer: vi.fn(() => mockProxy),
}));

vi.mock('../../../machine/session_handlers/events.handler.js', () => ({ handleEventsConnection: vi.fn() }));
vi.mock('../../../machine/session_handlers/stream.handler.js', () => ({ handleStreamConnection: vi.fn() }));

vi.mock('../../../machine/config.js', () => ({
  CONFIG: { proxyPort: 0 },
  default: { proxyPort: 0 },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const TEXT = 0x1;
const BINARY = 0x2;
const PING = 0x9;
const PONG = 0xa;
const CLOSE = 0x8;
const MASK_KEY = Buffer.from([0x0a, 0x0b, 0x0c, 0x0d]);

function frame(opcode: number, payload: Buffer): Buffer {
  const masked = mask(payload);
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | payload.length]), MASK_KEY, masked]);
  }
  // 载荷 ≥ 126 字节：长度用 126 + 2 字节表示
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length);
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | 126]), length, MASK_KEY, masked]);
}

function mask(payload: Buffer): Buffer {
  return Buffer.from(payload.map((byte, index) => byte ^ MASK_KEY[index % 4]));
}

function makeReq(pathname: string): IncomingMessage {
  return {
    url: `${pathname}?sessionId=${SESSION_ID}`,
    headers: { host: 'machine.local:8082' },
  } as unknown as IncomingMessage;
}

function makeSocket(): EventEmitter & { write: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> } {
  const socket = new EventEmitter() as EventEmitter & {
    write: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  };
  socket.write = vi.fn();
  socket.destroy = vi.fn(() => {
    Object.assign(socket, { destroyed: true });
  });
  return socket;
}

/** 走一遍 upgrade（fallback = 原始 CDP 代理路径），返回客户端 socket */
async function upgradeCdp(pathname: string, head: Buffer) {
  const { ProxyService } = await import('../../../machine/proxy.service.js');
  const service = new ProxyService({ proxyPort: 0 } as never);
  const socket = makeSocket();
  // 触发 HTTP server 的 upgrade 事件（等价于 handleWebSocketUpgrade）
  (service as unknown as { server: EventEmitter }).server.emit('upgrade', makeReq(pathname), socket, head);
  return socket;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CDP 代理连接的活动刷新（M1）', () => {
  it('PA-01: 客户端发来文本帧 → 刷新一次活动时间', async () => {
    const socket = await upgradeCdp(`/devtools/browser/abc`, Buffer.alloc(0));

    socket.emit('data', frame(TEXT, Buffer.from('{"id":1,"method":"Runtime.evaluate"}')));

    expect(mockSessionManager.updateActivity).toHaveBeenCalledTimes(1);
    expect(mockSessionManager.updateActivity).toHaveBeenCalledWith(SESSION_ID);
  });

  it('PA-02: 客户端只发 ping / pong / close（心跳）→ 不算活动', async () => {
    const socket = await upgradeCdp(`/devtools/browser/abc`, Buffer.alloc(0));

    for (let i = 0; i < 20; i++) {
      socket.emit('data', frame(PING, Buffer.alloc(4)));
      socket.emit('data', frame(PONG, Buffer.alloc(4)));
    }
    socket.emit('data', frame(CLOSE, Buffer.alloc(0)));

    expect(mockSessionManager.updateActivity).not.toHaveBeenCalled();
  });

  it('PA-03: 不再有「每秒无条件刷新活动时间」的定时器：连着什么都不发，活动时间也不动', async () => {
    await upgradeCdp(`/devtools/browser/abc`, Buffer.alloc(0));

    const before = vi.getTimerCount();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(before).toBe(0);
    expect(mockSessionManager.updateActivity).not.toHaveBeenCalled();
  });

  it('PA-04: 一块里多个数据帧只刷新一次；二进制帧也算活动', async () => {
    const socket = await upgradeCdp(`/devtools/browser/abc`, Buffer.alloc(0));

    socket.emit(
      'data',
      Buffer.concat([frame(TEXT, Buffer.from('a')), frame(TEXT, Buffer.from('b')), frame(BINARY, Buffer.from([1]))])
    );
    socket.emit('data', frame(BINARY, Buffer.from([1, 2, 3])));

    expect(mockSessionManager.updateActivity).toHaveBeenCalledTimes(2);
  });

  it('PA-05: upgrade 的 head 里已经是完整的帧 → 帧边界对齐，后面的 ping 不会被误当成数据帧', async () => {
    const head = frame(TEXT, Buffer.from('first'));
    const socket = await upgradeCdp(`/devtools/browser/abc`, head);

    // head 由 handleConnection 那一刻的活动兜底，这里不再单独刷新
    expect(mockSessionManager.updateActivity).not.toHaveBeenCalled();
    socket.emit('data', frame(PING, Buffer.alloc(4)));
    expect(mockSessionManager.updateActivity).not.toHaveBeenCalled();
    socket.emit('data', frame(TEXT, Buffer.from('second')));
    expect(mockSessionManager.updateActivity).toHaveBeenCalledTimes(1);
  });

  it('PA-06: head 里是一个长帧的前半段 → 后续载荷和 ping 都不会被误判成新帧', async () => {
    const whole = frame(TEXT, Buffer.alloc(200, 0x41));
    const socket = await upgradeCdp(`/devtools/browser/abc`, whole.subarray(0, 60));

    // 先喂 head 保证了帧边界对齐：剩下的 140 字节载荷 + 一个 ping 都不算活动
    socket.emit('data', Buffer.concat([whole.subarray(60), frame(PING, Buffer.alloc(4))]));
    expect(mockSessionManager.updateActivity).not.toHaveBeenCalled();

    socket.emit('data', frame(TEXT, Buffer.from('next message')));
    expect(mockSessionManager.updateActivity).toHaveBeenCalledTimes(1);
  });

  it('PA-07: 接入那一刻照旧登记连接（lastActivity = 接入时间）', async () => {
    await upgradeCdp(`/devtools/browser/abc`, Buffer.alloc(0));

    expect(mockSessionManager.handleConnection).toHaveBeenCalledWith(SESSION_ID);
    expect(mockProxy.ws).toHaveBeenCalledTimes(1);
  });

  it('PA-08: 连接关闭后摘掉 data 监听，之后的字节不再刷新活动时间', async () => {
    const socket = await upgradeCdp(`/devtools/browser/abc`, Buffer.alloc(0));

    socket.emit('close');
    socket.emit('data', frame(TEXT, Buffer.from('late')));

    expect(mockSessionManager.updateActivity).not.toHaveBeenCalled();
    expect(mockSessionManager.handleDisconnection).toHaveBeenCalledWith(SESSION_ID);
  });
});
