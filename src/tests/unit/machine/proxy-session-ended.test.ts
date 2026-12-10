/**
 * 机器端 CDP 代理：对「本机不存在的会话」在握手阶段就拒绝（issue #108）
 * 以前是接受连接后在代理层失败、每次一条 ERROR；机器人每分钟重连一次，日志被刷屏，
 * 客户端也只拿到一个 404、不知道该放弃。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import * as net from 'net';
import type { IncomingMessage } from 'http';

const mockSessionManager = vi.hoisted(() => {
  // Map 兜底的会话表：setSession/deleteSession 真正生效，getSession/getPort/getPath 从表里读
  const sessions = new Map<string, { port?: number; path?: string | null }>();
  return {
    sessions,
    handleConnection: vi.fn(),
    updateActivity: vi.fn(),
    handleDisconnection: vi.fn(),
    getPort: vi.fn((id: string) => sessions.get(id)?.port ?? null),
    getPath: vi.fn((id: string) => {
      const session = sessions.get(id);
      return session ? (session.path ?? null) : null;
    }),
    getSession: vi.fn((id: string) => sessions.get(id)),
    setSession: vi.fn((id: string, ctx: { port?: number; path?: string | null }) => {
      sessions.set(id, ctx);
    }),
    deleteSession: vi.fn((id: string) => sessions.delete(id)),
  };
});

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

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const OTHER_SESSION_ID = '0a1b2c3d-4e5f-4061-8293-a4b5c6d7e8f9';

function makeReq(sessionId: string): IncomingMessage {
  return {
    url: `/devtools/browser/abc?sessionId=${sessionId}`,
    headers: { host: 'machine.local:8082' },
  } as unknown as IncomingMessage;
}

function makeSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    write: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    destroyed: boolean;
  };
  socket.write = vi.fn();
  socket.end = vi.fn(() => {
    socket.destroyed = true;
  });
  socket.destroy = vi.fn(() => {
    socket.destroyed = true;
  });
  return socket;
}

/** 走一遍 upgrade（fallback = 原始 CDP 代理路径），返回客户端 socket */
async function upgradeCdp(sessionId: string) {
  const { ProxyService } = await import('../../../machine/proxy.service.js');
  const service = new ProxyService({ proxyPort: 0 } as never);
  const socket = makeSocket();
  (service as unknown as { server: EventEmitter }).server.emit('upgrade', makeReq(sessionId), socket, Buffer.alloc(0));
  return socket;
}

function writtenResponse(socket: { end: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn> }): string {
  const call = socket.end.mock.calls[0] ?? socket.write.mock.calls[0];
  return String(call?.[0] ?? '');
}

function parseRawHttp(raw: string): { statusLine: string; headers: Record<string, string>; body: unknown } {
  const [head, body] = raw.split('\r\n\r\n');
  const [statusLine, ...headerLines] = head.split('\r\n');
  const headers: Record<string, string> = {};
  for (const line of headerLines) {
    const index = line.indexOf(':');
    headers[line.slice(0, index).toLowerCase()] = line.slice(index + 1).trim();
  }
  return { statusLine, headers, body: JSON.parse(body) };
}

function allLogText(): string {
  return JSON.stringify([
    mockLogger.info.mock.calls,
    mockLogger.warn.mock.calls,
    mockLogger.error.mock.calls,
    mockLogger.debug.mock.calls,
  ]);
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  // 重装 Map 兜底的取值实现：清掉上一个用例遗留的 mockReturnValue 覆盖，会话表从空开始
  // （SE-02/SE-03 仍可用 mockReturnValue 覆盖；SE-08 走 setSession 种会话）
  mockSessionManager.sessions.clear();
  mockSessionManager.getPort.mockImplementation(
    (id: string) => mockSessionManager.sessions.get(id)?.port ?? null
  );
  mockSessionManager.getPath.mockImplementation((id: string) => {
    const session = mockSessionManager.sessions.get(id);
    return session ? (session.path ?? null) : null;
  });
  mockSessionManager.getSession.mockImplementation((id: string) => mockSessionManager.sessions.get(id));
  const { sessionEndedThrottle } = await import('../../../machine/session-ended-throttle.js');
  sessionEndedThrottle.reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('机器端 CDP 代理：会话不存在时握手阶段拒绝（issue #108）', () => {
  it('SE-01: 会话在本机不存在 → 410 Gone，带约定的头和正文，不去连上游', async () => {
    mockSessionManager.getPort.mockReturnValue(null);

    const socket = await upgradeCdp(SESSION_ID);
    const raw = writtenResponse(socket);
    const { statusLine, headers, body } = parseRawHttp(raw);

    expect(statusLine).toBe('HTTP/1.1 410 Gone');
    expect(headers['x-session-ended']).toBe('session_not_found');
    expect(headers['content-type']).toBe('application/json; charset=utf-8');
    expect(headers['content-length']).toBe(String(Buffer.byteLength(JSON.stringify(body))));
    expect(body.error).toBe('session_not_found');
    expect(body.message).toBe('会话不存在或已结束，请重新创建会话');
    expect(body.sessionId).toBe(SESSION_ID);

    // 没有接受连接：不转发、不登记连接
    expect(mockProxy.ws).not.toHaveBeenCalled();
    expect(mockSessionManager.handleConnection).not.toHaveBeenCalled();
  });

  it('SE-02: 有端口但缺路径信息的会话同样 410（接入只会失败，让客户端别重试）', async () => {
    mockSessionManager.setSession(SESSION_ID, { port: 9333, path: null });

    const socket = await upgradeCdp(SESSION_ID);

    expect(writtenResponse(socket)).toContain('HTTP/1.1 410 Gone');
    expect(mockProxy.ws).not.toHaveBeenCalled();
  });

  it('SE-03: 存在的会话照旧转发，不写任何拒绝响应', async () => {
    mockSessionManager.setSession(SESSION_ID, { port: 9333, path: '/devtools/browser/abc' });

    const socket = await upgradeCdp(SESSION_ID);

    expect(mockProxy.ws).toHaveBeenCalledTimes(1);
    expect(mockProxy.ws.mock.calls[0][3]).toEqual(
      expect.objectContaining({ target: 'ws://localhost:9333/devtools/browser/abc' })
    );
    expect(socket.end).not.toHaveBeenCalled();
    expect(socket.destroy).not.toHaveBeenCalled();
    expect(mockSessionManager.handleConnection).toHaveBeenCalledWith(SESSION_ID);
  });

  it('SE-04: 拒绝不是 ERROR：同一会话 60 秒内重连 10 次，窗口内只记 1 条，到点补 1 条带次数', async () => {
    mockSessionManager.getPort.mockReturnValue(null);

    for (let attempt = 0; attempt < 10; attempt++) {
      await upgradeCdp(SESSION_ID);
    }

    expect(mockLogger.error).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn.mock.calls[0][0]).toContain(SESSION_ID);
    // 被拒的请求不再逐条打印「收到升级请求 / sessionId / 端口」
    expect(mockLogger.info).not.toHaveBeenCalled();

    vi.advanceTimersByTime(59_000);
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);

    expect(mockLogger.warn).toHaveBeenCalledTimes(2);
    expect(mockLogger.warn.mock.calls[1][0]).toContain(SESSION_ID);
    expect(mockLogger.warn.mock.calls[1][0]).toContain('9 次');
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('SE-05: 不同会话各记各的', async () => {
    mockSessionManager.getPort.mockReturnValue(null);

    await upgradeCdp(SESSION_ID);
    await upgradeCdp(SESSION_ID);
    await upgradeCdp(OTHER_SESSION_ID);

    expect(mockLogger.warn).toHaveBeenCalledTimes(2);
    expect(mockLogger.warn.mock.calls[0][0]).toContain(SESSION_ID);
    expect(mockLogger.warn.mock.calls[1][0]).toContain(OTHER_SESSION_ID);
  });

  it('SE-06: 窗口结束后同一个会话再来，重新记第一条（不带上个窗口的次数）', async () => {
    mockSessionManager.getPort.mockReturnValue(null);

    await upgradeCdp(SESSION_ID);
    await upgradeCdp(SESSION_ID);
    vi.advanceTimersByTime(60_000);
    await upgradeCdp(SESSION_ID);

    // 第一条 + 到点的汇总（窗口内重复了 1 次）+ 新窗口的第一条（没有次数）
    const warnings = mockLogger.warn.mock.calls.map((call) => String(call[0]));
    expect(warnings).toHaveLength(3);
    expect(warnings[1]).toContain(SESSION_ID);
    expect(warnings[1]).toContain('1 次');
    expect(warnings[2]).toContain(SESSION_ID);
    expect(warnings[2]).not.toContain('次');
  });

  it('SE-07: 真实 socket：客户端读到的是完整可解析的 410 响应（正文不会被提前 destroy 截掉）', async () => {
    vi.useRealTimers();
    mockSessionManager.getPort.mockReturnValue(null);

    const { ProxyService } = await import('../../../machine/proxy.service.js');
    const service = new ProxyService({ proxyPort: 0 } as never);
    service.start();
    const server = (service as unknown as { server: { listening: boolean; once: (e: string, cb: () => void) => void } })
      .server;
    if (!server.listening) {
      await new Promise((resolve) => server.once('listening', resolve));
    }
    const address = (service as unknown as { server: { address: () => { port: number } | null } }).server.address();
    if (!address) throw new Error('代理服务器没有监听成功，拿不到端口');
    const proxyPort = address.port;

    const raw = await new Promise<Buffer>((resolve, reject) => {
      const client = net.connect({ host: '127.0.0.1', port: proxyPort }, () => {
        client.write(
          `GET /devtools/browser/abc?sessionId=${SESSION_ID} HTTP/1.1\r\n` +
            'Host: machine.local\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'
        );
      });
      const chunks: Buffer[] = [];
      client.on('data', (chunk: Buffer) => chunks.push(chunk));
      client.on('end', () => resolve(Buffer.concat(chunks)));
      client.on('error', reject);
    });
    await service.stop();

    const text = raw.toString('utf-8');
    const { statusLine, headers, body } = parseRawHttp(text);
    expect(statusLine).toBe('HTTP/1.1 410 Gone');
    expect(headers['x-session-ended']).toBe('session_not_found');
    expect(headers.connection).toBe('close');
    expect(body).toEqual({
      error: 'session_not_found',
      message: '会话不存在或已结束，请重新创建会话',
      sessionId: SESSION_ID,
    });
  });
});

describe('重连节流表 ReconnectThrottle', () => {
  it('ST-01: 第一次记一条，窗口内的后续只累计；到点回调给出窗口内的重复次数', async () => {
    const { ReconnectThrottle } = await import('../../../machine/session-ended-throttle.js');
    const onSummary = vi.fn();
    const throttle = new ReconnectThrottle({ windowMs: 60_000, maxEntries: 3, onSummary });

    expect(throttle.record('a')).toBe(true);
    for (let i = 0; i < 9; i++) {
      vi.advanceTimersByTime(1_000);
      expect(throttle.record('a')).toBe(false);
    }
    expect(onSummary).not.toHaveBeenCalled();

    vi.advanceTimersByTime(51_000);
    expect(onSummary).toHaveBeenCalledTimes(1);
    expect(onSummary).toHaveBeenCalledWith('a', 9);
    expect(throttle.size).toBe(0);
  });

  it('ST-02: 窗口内只有一次的会话，到点不打汇总（第一条已经记过了）', async () => {
    const { ReconnectThrottle } = await import('../../../machine/session-ended-throttle.js');
    const onSummary = vi.fn();
    const throttle = new ReconnectThrottle({ windowMs: 60_000, maxEntries: 3, onSummary });

    throttle.record('only-once');
    vi.advanceTimersByTime(60_000);

    expect(onSummary).not.toHaveBeenCalled();
    expect(throttle.size).toBe(0);
  });

  it('ST-03: 表有上限：塞满后淘汰最老的条目，表不会无限长', async () => {
    const { ReconnectThrottle } = await import('../../../machine/session-ended-throttle.js');
    const onSummary = vi.fn();
    const throttle = new ReconnectThrottle({ windowMs: 60_000, maxEntries: 5, onSummary });

    for (let i = 0; i < 50; i++) {
      throttle.record(`session-${i}`);
    }

    expect(throttle.size).toBe(5);
    // 最老的已被淘汰，再来算新的第一条
    expect(throttle.record('session-0')).toBe(true);
    expect(throttle.size).toBe(5);
    // 最新的还在累计
    expect(throttle.record('session-49')).toBe(false);
    // 到点只有「还在表里、且有重复」的条目打汇总；被淘汰的那 45 个（都只来过一次）不打
    vi.advanceTimersByTime(60_000);
    expect(onSummary).toHaveBeenCalledTimes(1);
    expect(onSummary).toHaveBeenCalledWith('session-49', 1);
    expect(throttle.size).toBe(0);
  });

  it('ST-04: reset 清空表并取消未到点的定时器', async () => {
    const { ReconnectThrottle } = await import('../../../machine/session-ended-throttle.js');
    const onSummary = vi.fn();
    const throttle = new ReconnectThrottle({ windowMs: 60_000, maxEntries: 5, onSummary });

    throttle.record('a');
    throttle.record('a');
    throttle.reset();

    expect(throttle.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(120_000);
    expect(onSummary).not.toHaveBeenCalled();
  });

  it('ST-05: 默认上限是有限值，节流窗口是 60 秒', async () => {
    const { ReconnectThrottle, RECONNECT_THROTTLE_WINDOW_MS, RECONNECT_THROTTLE_MAX_ENTRIES } =
      await import('../../../machine/session-ended-throttle.js');
    const throttle = new ReconnectThrottle({ onSummary: vi.fn() });

    expect(RECONNECT_THROTTLE_WINDOW_MS).toBe(60_000);
    expect(RECONNECT_THROTTLE_MAX_ENTRIES).toBeGreaterThan(0);
    expect(RECONNECT_THROTTLE_MAX_ENTRIES).toBeLessThanOrEqual(100_000);
    expect(throttle.maxEntries).toBe(RECONNECT_THROTTLE_MAX_ENTRIES);
  });
});

describe('机器端代理日志不输出原始 URL', () => {
  it('SE-08: 升级请求的查询串里有凭证类参数时打码，路径和 sessionId 保留', async () => {
    const { ProxyService } = await import('../../../machine/proxy.service.js');
    const { sessionManager } = await import('../../../machine/browser.service.js');
    // 种一个本地会话：会话存在（有 port/path）才会走到带 redactUrl 的升级请求日志；
    // 不存在的会话在握手阶段就回 410，到不了打码日志那一行
    sessionManager.setSession(SESSION_ID, {
      port: 9222,
      path: '/devtools/browser/abc',
      startTime: Date.now(),
      lastActivity: Date.now(),
    } as never);
    const service = new ProxyService({ proxyPort: 0 } as never);
    const socket = makeSocket();
    const req = {
      url: `/devtools/browser/abc?sessionId=${SESSION_ID}&token=TEST-SECRET-TOKEN&password=TEST-SECRET-PASS`,
      headers: { host: 'machine.local:8082' },
    } as unknown as IncomingMessage;
    try {
      (service as unknown as { server: EventEmitter }).server.emit('upgrade', req, socket, Buffer.alloc(0));

      const text = allLogText();
      expect(text).not.toContain('TEST-SECRET-TOKEN');
      expect(text).not.toContain('TEST-SECRET-PASS');
      expect(text).toContain(`sessionId=${SESSION_ID}`);
    } finally {
      sessionManager.deleteSession(SESSION_ID);
    }
  });
});
