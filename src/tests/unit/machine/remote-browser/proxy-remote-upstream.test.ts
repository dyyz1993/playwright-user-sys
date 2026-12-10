/**
 * CDP 代理对远程会话的透传（PR-1）单元测试。
 * 会话带 SessionInfo.remote 时，升级请求转发到 provider 的上游 wss 并附加 provider 的头；
 * 410 判定改为「会话不存在于 Map」，`!port` 不再把远程会话误杀。
 * http-proxy 全程 mock，只验证传参。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import type { IncomingMessage } from 'http';

const mockSessionManager = vi.hoisted(() => ({
  handleConnection: vi.fn(),
  updateActivity: vi.fn(),
  handleDisconnection: vi.fn(),
  getPort: vi.fn(() => null),
  getPath: vi.fn(() => null),
  getSession: vi.fn(() => null),
}));

vi.mock('../../../../machine/browser.service.js', () => ({
  sessionManager: mockSessionManager,
  browserService: mockSessionManager,
}));

const mockProxy = vi.hoisted(() => ({ on: vi.fn(), ws: vi.fn(), web: vi.fn() }));
vi.mock('http-proxy', () => ({
  default: { createProxyServer: vi.fn(() => mockProxy) },
  createProxyServer: vi.fn(() => mockProxy),
}));

vi.mock('../../../../machine/session_handlers/events.handler.js', () => ({ handleEventsConnection: vi.fn() }));
vi.mock('../../../../machine/session_handlers/stream.handler.js', () => ({ handleStreamConnection: vi.fn() }));

vi.mock('../../../../machine/config.js', () => ({
  CONFIG: { proxyPort: 0 },
  default: { proxyPort: 0 },
}));

const mockGetRuntime = vi.hoisted(() => ({ fn: vi.fn(() => null) }));
vi.mock('../../../../machine/remote-browser/config.js', () => ({
  getRemoteBrowserRuntime: (...args: unknown[]) => mockGetRuntime.fn(...(args as [])),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const UPSTREAM_WS = 'wss://browser.dev/cf-session-1';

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

async function upgrade(sessionId: string, req?: IncomingMessage) {
  const { ProxyService } = await import('../../../../machine/proxy.service.js');
  const service = new ProxyService({ proxyPort: 0 } as never);
  const socket = makeSocket();
  (service as unknown as { server: EventEmitter }).server.emit(
    'upgrade',
    req ?? makeReq(sessionId),
    socket,
    Buffer.alloc(0)
  );
  return socket;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetRuntime.fn.mockReturnValue(null);
});

describe('远程会话的 CDP 代理透传', () => {
  it('P-01: 带 remote 的会话转发到 upstreamWs（wss）， secure + 无本地端口也能过 410 判定', async () => {
    mockSessionManager.getSession.mockReturnValue({
      remote: { provider: 'manual', providerSessionId: SESSION_ID, upstreamWs: UPSTREAM_WS, connectedAt: 1 },
    });

    await upgrade(SESSION_ID);

    expect(mockProxy.ws).toHaveBeenCalledTimes(1);
    const options = mockProxy.ws.mock.calls[0][3];
    // ignorePath=true：厂商地址原样发出，不拼客户端的路径和查询串（厂商地址自带
    // token / keepAlive 查询串时，拼接会产出畸形请求行，见 proxy-upstream-path.test.ts）
    expect(options).toMatchObject({ target: UPSTREAM_WS, ws: true, secure: true, ignorePath: true });
    expect(options.headers).toBeUndefined(); // static-ws 没有附加头
    expect(mockSessionManager.handleConnection).toHaveBeenCalledWith(SESSION_ID);
  });

  it('P-02: provider 提供 connectionHeaders 时透传 Authorization（凭证只进请求头）', async () => {
    mockSessionManager.getSession.mockReturnValue({
      remote: { provider: 'cf-main', providerSessionId: 'cf-1', upstreamWs: UPSTREAM_WS, connectedAt: 1 },
    });
    mockGetRuntime.fn.mockReturnValue({
      findProvider: (name: string) =>
        name === 'cf-main' ? { connectionHeaders: () => ({ Authorization: 'Bearer SECRET-TOKEN' }) } : undefined,
    });

    await upgrade(SESSION_ID);

    const options = mockProxy.ws.mock.calls[0][3];
    expect(options.headers).toEqual({ Authorization: 'Bearer SECRET-TOKEN' });
    expect(options.target).toBe(UPSTREAM_WS);
  });

  it('P-03: 远程会话即使 getPort/getPath 都是 null 也照常转发（410 判定不再看 !port）', async () => {
    mockSessionManager.getSession.mockReturnValue({
      remote: { provider: 'manual', providerSessionId: SESSION_ID, upstreamWs: UPSTREAM_WS, connectedAt: 1 },
    });
    // getPort / getPath 默认就是 null：旧逻辑（!port || path === null）会把远程会话误杀成 410

    const socket = await upgrade(SESSION_ID);

    expect(mockProxy.ws).toHaveBeenCalledTimes(1);
    expect(socket.end).not.toHaveBeenCalled();
  });

  it('P-04: 会话不存在于 Map → 410（判定是「Map 里查不到」，不是 !port）', async () => {
    mockSessionManager.getSession.mockReturnValue(undefined);

    const socket = await upgrade(SESSION_ID);

    expect(mockProxy.ws).not.toHaveBeenCalled();
    const raw = String(socket.end.mock.calls[0]?.[0] ?? '');
    expect(raw).toContain('HTTP/1.1 410 Gone');
  });

  it('P-05: 本地会话（无 remote）走 localhost 上游，行为不变', async () => {
    mockSessionManager.getSession.mockReturnValue({ port: 9333, path: '/devtools/browser/abc' });
    mockSessionManager.getPort.mockReturnValue(9333);
    mockSessionManager.getPath.mockReturnValue('/devtools/browser/abc');

    await upgrade(SESSION_ID);

    const options = mockProxy.ws.mock.calls[0][3];
    expect(options).toEqual({ ws: true, target: 'ws://localhost:9333/devtools/browser/abc' });
    expect(options.headers).toBeUndefined();
    expect(options.secure).toBeUndefined();
  });

  it('P-06: 上游地址不进日志（provider 名可以进，wss URL 不打）', async () => {
    mockSessionManager.getSession.mockReturnValue({
      remote: { provider: 'cf-main', providerSessionId: 'cf-1', upstreamWs: UPSTREAM_WS, connectedAt: 1 },
    });

    await upgrade(SESSION_ID);

    const { logger } = await import('@shared/utils/logger.js');
    const logText = JSON.stringify([
      (logger as { info: ReturnType<typeof vi.fn> }).info.mock.calls,
      (logger as { warn: ReturnType<typeof vi.fn> }).warn.mock.calls,
    ]);
    expect(logText).not.toContain(UPSTREAM_WS);
    expect(logText).toContain('cf-main');
  });
});
