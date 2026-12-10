/**
 * 回归：经代理接入的 CDP 客户端被强杀后，代理进程不能崩。
 *
 * 真实网关事故：客户端进程被强杀约 200ms 后机器端进程崩溃——
 * cleanupProxyListeners() 对客户端 socket 调 removeAllListeners('error')，
 * 把 http-proxy 挂的监听一并摘掉；客户端断开后上游（本地浏览器 / 云端厂商）
 * 还有画面帧、CDP 事件在途，往已断开的 socket 写入失败 → emit 'error'（EPIPE）
 * → 没有任何监听 → uncaughtException → process.exit(1)，这台机器上所有会话都没了。
 *
 * 本测试用真实 ProxyService + 本地上游（握手成功后每 10ms 往回写一帧）+ 真实
 * 客户端 socket（手工完成 WebSocket 握手后 resetAndDestroy 模拟强杀），循环
 * 多次连接。断言：全程没有未捕获异常、代理仍在监听、之后一个正常客户端仍能
 * 经代理接入并收到帧。旧代码上会在循环中抓到 EPIPE。
 */
import { createServer, type Server } from 'http';
import net from 'net';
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

vi.mock('../../../machine/browser.service.js', () => ({
  sessionManager: mockSessionManager,
  browserService: mockSessionManager,
}));

vi.mock('../../../machine/session_handlers/events.handler.js', () => ({ handleEventsConnection: vi.fn() }));
vi.mock('../../../machine/session_handlers/stream.handler.js', () => ({ handleStreamConnection: vi.fn() }));

vi.mock('../../../machine/config.js', () => ({
  CONFIG: { proxyPort: 0 },
  default: { proxyPort: 0 },
}));

const mockGetRuntime = vi.hoisted(() => ({ fn: vi.fn(() => null) }));
vi.mock('../../../machine/remote-browser/config.js', () => ({
  getRemoteBrowserRuntime: (...args: unknown[]) => mockGetRuntime.fn(...(args as [])),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const RESET_ROUNDS = 50;
/** 客户端强杀后，上游每条连接还继续写帧的时长：保证强杀瞬间有数据在途 */
const UPSTREAM_FRAMES = 3000;
const UPSTREAM_FRAME_INTERVAL_MS = 1;
/** 半关（FIN）与 RST 之间的间隔：复现窗口对时序敏感，覆盖一个从 0 到 100ms 的扫描区间 */
const RESET_AFTER_HALF_CLOSE_MS = [0, 1, 3, 10, 30, 100];

let upstreamPort = 0;
let proxyPort = 0;
let upstreamServer: Server;
let upstreamWss: WebSocketServer;
let proxyServer: Server;
let stopProxy: (() => Promise<void>) | undefined;
/** 每条上游连接的写帧定时器，afterAll 里统一清掉 */
const upstreamWriters: NodeJS.Timeout[] = [];

beforeAll(async () => {
  // 本地上游：握手成功后每 10ms 往回写一帧（模拟 CDP 事件 / 画面帧持续推送）
  upstreamServer = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  upstreamWss = new WebSocketServer({ noServer: true });
  upstreamServer.on('upgrade', (_req, socket, head) => {
    upstreamWss.handleUpgrade(_req, socket, head, (ws) => {
      // 稍等代理侧 pipe 建立再写帧：握手回调里同步 send 的帧会在 pipe 建立前到达并被吞掉
      //（http-proxy 的 ws-incoming 用 proxySocket.pipe(socket) 转发，建立前的数据不保证送达）
      setTimeout(() => {
        let sent = 0;
        const timer = setInterval(() => {
          if (sent >= UPSTREAM_FRAMES) {
            clearInterval(timer);
            return;
          }
          try {
            ws.send(Buffer.from(`frame-${++sent}`));
          } catch {
            clearInterval(timer);
          }
        }, UPSTREAM_FRAME_INTERVAL_MS);
        upstreamWriters.push(timer);
        ws.on('close', () => clearInterval(timer));
        ws.on('error', () => clearInterval(timer));
      }, 50);
    });
  });
  await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
  upstreamPort = (upstreamServer.address() as AddressInfo).port;

  // 真实代理服务（server 在构造器里创建，不 start 也能监听随机端口）
  const { ProxyService } = await import('../../../machine/proxy.service.js');
  const service = new ProxyService({ proxyPort: 0 } as never);
  proxyServer = (service as unknown as { server: Server }).server;
  stopProxy = () => service.stop();
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
  proxyPort = (proxyServer.address() as AddressInfo).port;

  mockSessionManager.getSession.mockReturnValue({ port: upstreamPort, path: '/devtools/browser/abc' });
  mockSessionManager.getPort.mockReturnValue(upstreamPort);
  mockSessionManager.getPath.mockReturnValue('/devtools/browser/abc');
});

/** 带超时的 Promise：测试收尾不能被不肯退出的连接挂住 */
function withTimeout(promise: Promise<void>, ms: number, label: string): Promise<void> {
  return Promise.race([
    promise,
    delay(ms).then(() => {
      console.warn(`[proxy-epipe-crash.test] ${label} 超时（${ms}ms），强制继续收尾`);
    }),
  ]);
}

afterAll(async () => {
  for (const timer of upstreamWriters) {
    clearInterval(timer);
  }
  upstreamWss.clients.forEach((ws) => ws.terminate());
  await withTimeout(new Promise<void>((resolve) => upstreamServer.close(() => resolve())), 3000, 'upstream close');
  await withTimeout(
    (async () => {
      await stopProxy?.();
    })(),
    3000,
    'proxy close'
  );
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 经真实代理接一个 ws 客户端并等到上游推来的第一帧（说明 上游→代理→客户端 链路活跃），
 * 返回 { client, underlying }。underlying 是 ws 客户端的底层 net socket，用于模拟强杀。
 */
async function connectAndReceiveFrame(timeoutMs = 5000): Promise<{ client: WebSocket; underlying: net.Socket }> {
  const client = new WebSocket(`ws://127.0.0.1:${proxyPort}/?sessionId=${SESSION_ID}`);
  await new Promise<void>((resolve, reject) => {
    client.once('open', resolve);
    client.once('error', reject);
    client.once('unexpected-response', (_req: unknown, res: { statusCode: number }) => {
      reject(new Error(`握手被拒: ${res.statusCode}`));
    });
    setTimeout(() => reject(new Error('open 4s timeout')), 4000);
  });
  const gotFrame = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    client.once('message', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  if (!gotFrame) {
    throw new Error(`代理接入后 ${timeoutMs}ms 没收到上游推来的帧`);
  }
  const underlying = (client as unknown as { _socket: net.Socket })._socket;
  return { client, underlying };
}

describe('经代理接入的客户端被强杀：代理进程不崩（EPIPE 回归）', () => {
  it(`强杀 ${RESET_ROUNDS} 个客户端连接：无未捕获异常，代理仍在监听，正常客户端随后仍能接入收到帧`, async () => {
    // 测试内接住未捕获异常（否则 vitest 直接崩，旧代码的 EPIPE 也看不到）
    const uncaught: Array<{ message: string; stack?: string }> = [];
    const uncaughtHandler = (error: Error) => {
      uncaught.push({ message: error.message, stack: error.stack });
    };
    process.prependListener('uncaughtException', uncaughtHandler);

    try {
      for (let round = 0; round < RESET_ROUNDS; round++) {
        const { underlying } = await connectAndReceiveFrame();
        // 已经收到上游的帧、转发链路活跃：此刻断开客户端。
        // 两种方式交替：resetAndDestroy = 强杀（RST）；end = 半关（FIN 先到，上游还在写帧）。
        // 生产事故是后者的时序：'end'/'close' 先到把 error 监听摘光，上游在途帧写失败 → EPIPE 无人接
        if (round % 2 === 0) {
          // 强杀：RST 立即到达
          underlying.resetAndDestroy();
          await delay(5);
        } else {
          // 先半关（FIN 到达、'end' 处理并摘掉 error 监听），立刻再 RST（上游来不及停写）
          underlying.end();
          await delay(RESET_AFTER_HALF_CLOSE_MS[round % RESET_AFTER_HALF_CLOSE_MS.length]);
          underlying.resetAndDestroy();
          await delay(5);
        }
      }
      // 让强杀后残余的在途错误全部冒出来
      await delay(300);

      expect(uncaught.map((e) => `${e.message}\n${e.stack ?? ''}`).join('\n\n')).toBe('');
      expect(proxyServer.listening).toBe(true);
    } finally {
      process.removeListener('uncaughtException', uncaughtHandler);
    }

    // 进程还活着：一个正常客户端仍能经代理接入并收到上游的帧
    //（connectAndReceiveFrame 内部已在收到帧后才返回）
    const { client } = await connectAndReceiveFrame();
    client.close();
  }, 120000);
});
