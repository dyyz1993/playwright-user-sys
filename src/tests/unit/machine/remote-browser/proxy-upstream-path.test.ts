/**
 * 远程会话 CDP 转发的上游请求路径（真实代理 + 真实本地上游，不 mock http-proxy）。
 *
 * 为什么：http-proxy 拼上游请求行的默认规则是「目标地址的路径 + 客户端请求的
 * 路径和查询串」（common.setupOutgoing → urlJoin）。厂商地址自带查询串
 * （token、keepAlive）时，客户端的 /?sessionId=… 会被接进厂商的查询串里，
 * 拼出畸形请求行（…?token=…&keepAlive=true/?sessionId=…）；实测这种连接
 * 一断开，厂商会把该会话的其它连接一起重置（Hyperbrowser 端到端 4 轮全败
 * 的根因）。远程分支因此设置 ignorePath=true：厂商地址原样发出，一字不差。
 *
 * 断言方式：起一个本地 http 上游，在 upgrade 事件里读 req.url（= 上游实际
 * 收到的请求路径和查询串），用真实 ws 客户端 → 真实 http-proxy → 本地上游
 * 完整走一遍握手。urlJoin 的语义也决定了本地会话的形态（目标路径 + /
 * + 客户端查询串），一并锁住防止回归。
 */
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { WebSocketServer, WebSocket } from 'ws';
import { describe, it, expect, vi, afterAll } from 'vitest';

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

const SESSION_ID = 'session-1';
const FAKE_VENDOR_TOKEN = 'FAKE_VENDOR_TOKEN';

let upstreamPort = 0;
let proxyPort = 0;
/** 上游实际收到的请求行（req.url），按到达顺序记录 */
const upstreamUpgrades: string[] = [];
const openSockets: Array<{ terminate: () => void }> = [];
let upstreamServer: Server;
let upstreamWss: WebSocketServer;
let proxyServer: Server;
let stopProxy: (() => Promise<void>) | undefined;

beforeAll(async () => {
  // 本地上游：upgrade 事件里记录「上游实际收到的请求行」，然后正常完成握手
  upstreamServer = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  upstreamWss = new WebSocketServer({ noServer: true });
  upstreamServer.on('upgrade', (req, socket, head) => {
    upstreamUpgrades.push(req.url ?? '');
    upstreamWss.handleUpgrade(req, socket, head, (ws) => {
      openSockets.push(ws);
    });
  });
  await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
  upstreamPort = (upstreamServer.address() as AddressInfo).port;

  // 真实代理服务（proxy.service.ts 的 server 在构造器里创建，不监听 start 端口也能用）
  const { ProxyService } = await import('../../../../machine/proxy.service.js');
  const service = new ProxyService({ proxyPort: 0 } as never);
  proxyServer = (service as unknown as { server: Server }).server;
  stopProxy = () => service.stop();
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
  proxyPort = (proxyServer.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const socket of openSockets) {
    try {
      socket.terminate();
    } catch {
      // 已经断开
    }
  }
  await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
  await stopProxy?.();
});

/** 从 ws 客户端经真实代理连一次（远程或本地由 session mock 决定），等上游记录到请求行 */
async function proxyOnce(): Promise<string> {
  const before = upstreamUpgrades.length;
  const client = new WebSocket(`ws://127.0.0.1:${proxyPort}/?sessionId=${SESSION_ID}`);
  openSockets.push(client);
  // 握手成功或失败都不影响断言：上游在收到升级请求时就已记录
  await new Promise<void>((resolve) => {
    client.once('open', resolve);
    client.once('error', resolve);
    client.once('close', resolve);
  });
  // 等上游记录到这一条（事件先于握手完成，正常情况下客户端 open 时已记录）
  for (let i = 0; i < 200; i++) {
    if (upstreamUpgrades.length > before) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect(upstreamUpgrades.length).toBeGreaterThan(before);
  return upstreamUpgrades[upstreamUpgrades.length - 1];
}

describe('远程会话：厂商地址原样透传（ignorePath=true）', () => {
  it('厂商地址带查询串（token / keepAlive）：上游收到的请求行一字不差', async () => {
    const vendorWs = `ws://127.0.0.1:${upstreamPort}/browser/hb-1/cdp/devtools/browser/hb-1?token=${FAKE_VENDOR_TOKEN}&keepAlive=true`;
    mockSessionManager.getSession.mockReturnValue({
      remote: { provider: 'hyperbrowser', providerSessionId: 'hb-1', upstreamWs: vendorWs, connectedAt: 1 },
    });

    const upstreamPath = await proxyOnce();

    expect(upstreamPath).toBe(`/browser/hb-1/cdp/devtools/browser/hb-1?token=${FAKE_VENDOR_TOKEN}&keepAlive=true`);
    // 客户端的 sessionId 查询串绝不会被接到厂商地址后面
    expect(upstreamPath).not.toContain('sessionId=');
  });

  it('厂商地址不带查询串：上游收到的就是厂商路径本身（不会被接上 /?sessionId=…）', async () => {
    const vendorWs = `ws://127.0.0.1:${upstreamPort}/browser/cf-1`;
    mockSessionManager.getSession.mockReturnValue({
      remote: { provider: 'cloudflare', providerSessionId: 'cf-1', upstreamWs: vendorWs, connectedAt: 1 },
    });

    const upstreamPath = await proxyOnce();

    expect(upstreamPath).toBe('/browser/cf-1');
    expect(upstreamPath).not.toContain('sessionId=');
  });
});

describe('本地会话：转发路径与改动前一致', () => {
  it('客户端 /?sessionId=… 经代理后是 /devtools/browser/<id>/?sessionId=<id> 形态', async () => {
    mockSessionManager.getSession.mockReturnValue({ port: upstreamPort, path: '/devtools/browser/abc' });
    mockSessionManager.getPort.mockReturnValue(upstreamPort);
    mockSessionManager.getPath.mockReturnValue('/devtools/browser/abc');

    const upstreamPath = await proxyOnce();

    expect(upstreamPath).toBe(`/devtools/browser/abc/?sessionId=${SESSION_ID}`);
  });
});
