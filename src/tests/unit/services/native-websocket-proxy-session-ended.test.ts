/**
 * 管理端 `/ws/connect?sessionId=…`：会话明确已结束就在转发前回 410（issue #108）
 *
 * 两个不能误拒的点：
 * - `disconnected` 不是终态：保活期内重连回同一个会话是正常用法；
 * - 拿不准（保活期配置读不到、断开时间缺失、状态判断本身出错）就照旧转发，让机器端去判。
 *
 * 这里用真的 http-proxy + 真的 HTTP 服务跑，不 mock 代理：上游的 410 要原样传到客户端（以前担心会变 502）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as http from 'http';
import * as net from 'net';
import type { AddressInfo } from 'net';

const mockFindByApiKey = vi.fn();
const mockFindById = vi.fn();

vi.mock('../../../models/user.model.js', () => ({
  UserModel: { findByApiKey: mockFindByApiKey },
}));

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: { findById: mockFindById },
}));

vi.mock('../../../services/session.service.js', () => ({
  createBrowserSession: vi.fn(),
  handleSessionDisconnect: vi.fn(),
}));

const mockGetMachine = vi.fn();
vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: { getMachine: mockGetMachine },
}));

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn(),
}));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

const SESSION_ID = '11111111-2222-4333-8444-555555555555';
const FAKE_API_KEY = 'TEST-FAKE-API-KEY-DO-NOT-USE';
const KEEPALIVE_MS = 600_000;
const TEN_MINUTES = 10 * 60 * 1000;

interface UpgradeResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** 像浏览器 / puppeteer 那样发一个 WebSocket 升级请求，把服务端的 HTTP 响应读回来 */
function sendUpgrade(port: number, pathAndQuery: string): Promise<UpgradeResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathAndQuery,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket' },
    });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf-8') })
      );
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

function listen(server: http.Server | net.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function close(server: http.Server | net.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    // 真实升级成功后挂在服务端的连接要主动断开，否则 close 的回调一直等
    server.closeAllConnections?.();
  });
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    user_id: 1,
    machine_id: 'machine-for-test',
    status: 'connected',
    error_message: null,
    disconnected_at: null,
    end_time: null,
    ...overrides,
  };
}

describe('管理端 /ws/connect 重连已有会话：终态回 410，拿不准就转发', () => {
  let managerServer: http.Server;
  let managerPort: number;
  let service: { close: () => void };
  let upstreamServer: http.Server;
  let upstreamHits: { url: string; headers: http.IncomingHttpHeaders }[];
  /** 上游对升级请求的应答：默认 418 + 自定义头，用来证明请求真的到了上游 */
  let upstreamReply: { statusLine: string; extraHeaders: Record<string, string>; body: string };

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv('DISCONNECTION_TIMEOUT', String(KEEPALIVE_MS));
    mockFindByApiKey.mockResolvedValue({ id: 1, status: 'active' });
    upstreamHits = [];
    upstreamReply = {
      statusLine: "HTTP/1.1 418 I'm a teapot",
      extraHeaders: { 'X-Upstream': 'hit' },
      body: '{}',
    };

    upstreamServer = http.createServer();
    upstreamServer.on('upgrade', (req, res) => {
      upstreamHits.push({ url: req.url ?? '', headers: req.headers });
      const headers = { ...upstreamReply.extraHeaders, 'Content-Type': 'application/json', Connection: 'close' };
      const headerLines = Object.entries(headers)
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join('');
      res.write(
        `${upstreamReply.statusLine}\r\n${headerLines}Content-Length: ${Buffer.byteLength(upstreamReply.body)}\r\n\r\n${upstreamReply.body}`
      );
      res.end();
    });
    const upstreamPort = await listen(upstreamServer);
    mockGetMachine.mockReturnValue({ ip: '127.0.0.1', proxy_port: upstreamPort });

    const { NativeWebSocketProxyService } = await import('../../../services/native-websocket-proxy.service.js');
    managerServer = http.createServer();
    service = new NativeWebSocketProxyService(managerServer as never);
    managerPort = await listen(managerServer);
  });

  afterEach(async () => {
    service?.close();
    await close(managerServer);
    await close(upstreamServer);
    vi.unstubAllEnvs();
  });

  const connectPath = `/ws/connect?sessionId=${SESSION_ID}&apiKey=${FAKE_API_KEY}`;
  const connect = () => sendUpgrade(managerPort, connectPath);

  function expectSessionEnded(
    result: UpgradeResult,
    expected: { kind: string; status?: string; reason?: string }
  ): void {
    expect(result.status).toBe(410);
    expect(result.headers['x-session-ended']).toBe(expected.kind);
    expect(result.headers['content-type']).toContain('application/json');
    expect(JSON.parse(result.body).error).toBe(expected.kind);
    expect(JSON.parse(result.body).message).toBeTruthy();
    if (expected.status) {
      expect(result.headers['x-session-status']).toBe(expected.status);
      expect(JSON.parse(result.body).status).toBe(expected.status);
    } else {
      expect(result.headers['x-session-status']).toBeUndefined();
    }
    if (expected.reason) {
      expect(result.headers['x-session-reason']).toBe(expected.reason);
      expect(JSON.parse(result.body).reason).toBe(expected.reason);
    }
    // 明确已结束：没有去连机器端
    expect(upstreamHits).toHaveLength(0);
  }

  it.each([
    ['expired', 'resource_pressure'],
    ['error', 'browser_crashed'],
    ['completed', null],
  ])('MG-01: 终态 %s → 410 + X-Session-Ended: session_ended，带终态和原因（%s）', async (status, reason) => {
    mockFindById.mockResolvedValue(session({ status, error_message: reason }));

    const result = await connect();

    expectSessionEnded(result, { kind: 'session_ended', status, reason: reason ?? undefined });
    // 可预期的常态，不是错误
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('MG-02: disconnected 且已超过保活期 → 410，终态 disconnected', async () => {
    mockFindById.mockResolvedValue(
      session({ status: 'disconnected', disconnected_at: new Date(Date.now() - KEEPALIVE_MS - TEN_MINUTES) })
    );

    expectSessionEnded(await connect(), { kind: 'session_ended', status: 'disconnected' });
  });

  it('MG-02b: 真实数据长这样——disconnected 且只有 end_time（结算时写的，没有 disconnected_at），超过保活期 → 410', async () => {
    // 释放 / 断开结算走 markDisconnected：只写 end_time，不写 disconnected_at
    mockFindById.mockResolvedValue(
      session({ status: 'disconnected', end_time: new Date(Date.now() - KEEPALIVE_MS - 1) })
    );

    expectSessionEnded(await connect(), { kind: 'session_ended', status: 'disconnected' });
  });

  it('MG-02c: 已释放的会话（disconnected）还在保活期内 → 不在管理端拒，照旧转发，由机器端回 410', async () => {
    mockFindById.mockResolvedValue(session({ status: 'disconnected', end_time: new Date(Date.now() - 60_000) }));

    const result = await connect();

    expect(result.status).toBe(418);
    expect(upstreamHits).toHaveLength(1);
  });

  it('MG-03: disconnected 且还在保活期内 → 照旧转发', async () => {
    mockFindById.mockResolvedValue(
      session({ status: 'disconnected', disconnected_at: new Date(Date.now() - KEEPALIVE_MS + 60_000) })
    );

    const result = await connect();

    expect(result.status).toBe(418);
    expect(result.headers['x-upstream']).toBe('hit');
    expect(upstreamHits).toHaveLength(1);
    expect(upstreamHits[0].url).toContain(`sessionId=${SESSION_ID}`);
  });

  it.each([['created'], ['connected']])('MG-04: 状态 %s → 照旧转发', async (status) => {
    mockFindById.mockResolvedValue(session({ status }));

    const result = await connect();

    expect(result.status).toBe(418);
    expect(upstreamHits).toHaveLength(1);
  });

  it('MG-05: 保活期配置读不到 → 拿不准，照旧转发（哪怕断开已经很早）', async () => {
    vi.stubEnv('DISCONNECTION_TIMEOUT', '');
    mockFindById.mockResolvedValue(
      session({ status: 'disconnected', disconnected_at: new Date(Date.now() - 100 * TEN_MINUTES) })
    );

    const result = await connect();

    expect(result.status).toBe(418);
    expect(upstreamHits).toHaveLength(1);
  });

  it('MG-06: 保活期配置非法 → 拿不准，照旧转发', async () => {
    vi.stubEnv('DISCONNECTION_TIMEOUT', 'not-a-number');
    mockFindById.mockResolvedValue(
      session({ status: 'disconnected', disconnected_at: new Date(Date.now() - 100 * TEN_MINUTES) })
    );

    const result = await connect();

    expect(result.status).toBe(418);
    expect(upstreamHits).toHaveLength(1);
  });

  it('MG-07: disconnected 但断开时间缺失 / 解析不了 → 拿不准，照旧转发', async () => {
    mockFindById.mockResolvedValue(session({ status: 'disconnected', disconnected_at: null }));

    expect((await connect()).status).toBe(418);

    mockFindById.mockResolvedValue(session({ status: 'disconnected', disconnected_at: 'not-a-date' }));
    expect((await connect()).status).toBe(418);
    expect(upstreamHits).toHaveLength(2);
  });

  it('MG-08: 状态判断本身出错 → 不拒绝，照旧转发', async () => {
    const broken = session();
    Object.defineProperty(broken, 'status', {
      get() {
        throw new Error('status getter blew up');
      },
    });
    mockFindById.mockResolvedValue(broken);

    const result = await connect();

    expect(result.status).toBe(418);
    expect(upstreamHits).toHaveLength(1);
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('MG-09: 库里查不到这个会话 → 410 + X-Session-Ended: session_not_found', async () => {
    mockFindById.mockResolvedValue(null);

    expectSessionEnded(await connect(), { kind: 'session_not_found' });
    expect(JSON.parse((await connect()).body).message).toBe('会话不存在或已结束，请重新创建会话');
  });

  it('MG-10: 机器端回了 410 → 原样传给客户端（状态码、头、正文都在），不是 502', async () => {
    mockFindById.mockResolvedValue(session({ status: 'connected' }));
    upstreamReply = {
      statusLine: 'HTTP/1.1 410 Gone',
      extraHeaders: { 'X-Session-Ended': 'session_not_found', 'X-Session-Id': SESSION_ID },
      body: JSON.stringify({ error: 'session_not_found', message: '会话不存在或已结束，请重新创建会话' }),
    };

    const result = await connect();

    expect(result.status).toBe(410);
    expect(result.headers['x-session-ended']).toBe('session_not_found');
    expect(result.headers['x-session-id']).toBe(SESSION_ID);
    expect(JSON.parse(result.body)).toEqual({
      error: 'session_not_found',
      message: '会话不存在或已结束，请重新创建会话',
    });
    expect(upstreamHits).toHaveLength(1);
  });

  it('MG-11: 结束原因里有中文 → 头里降级成可打印字符，正文保留全文，响应不会因此失败', async () => {
    mockFindById.mockResolvedValue(session({ status: 'error', error_message: '浏览器进程崩溃 (crashed)' }));

    const result = await connect();

    expect(result.status).toBe(410);
    expect(result.headers['x-session-reason']).not.toContain('浏览器');
    expect(JSON.parse(result.body).reason).toBe('浏览器进程崩溃 (crashed)');
  });

  it('MG-12: 认证仍然先于状态判断：无效 key 查不到会话状态', async () => {
    mockFindByApiKey.mockResolvedValue(null);
    mockFindById.mockResolvedValue(session({ status: 'expired' }));

    const result = await connect();

    expect(result.status).toBe(401);
    expect(mockFindById).not.toHaveBeenCalled();
  });

  it('MG-13: 打码：日志里的升级请求 URL 不含 apiKey，路径和 sessionId 保留', async () => {
    mockFindById.mockResolvedValue(session({ status: 'expired' }));

    const result = await sendUpgrade(
      managerPort,
      `/ws/connect?sessionId=${SESSION_ID}&apiKey=${FAKE_API_KEY}&token=TEST-FAKE-TOKEN&password=TEST-FAKE-PASS`
    );
    // 等异步的升级处理把日志都写完
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(result.status).toBe(410);
    const logged = JSON.stringify([
      mockLogger.info.mock.calls,
      mockLogger.warn.mock.calls,
      mockLogger.error.mock.calls,
      mockLogger.debug.mock.calls,
    ]);
    expect(logged).not.toContain(FAKE_API_KEY);
    expect(logged).not.toContain('TEST-FAKE-TOKEN');
    expect(logged).not.toContain('TEST-FAKE-PASS');
    expect(logged).toContain(`sessionId=${SESSION_ID}`);
    expect(logged).toContain('/ws/connect');
  });
});

describe('redactUrl', () => {
  it('R-01: 路径和普通参数原样，凭证类参数打码', async () => {
    const { redactUrl } = await import('../../../shared/utils/session-ended.js');

    expect(redactUrl('/ws/connect?sessionId=abc&apiKey=TEST-SECRET-1&width=800&api_key=TEST-SECRET-2')).toBe(
      '/ws/connect?sessionId=abc&apiKey=***&width=800&api_key=***'
    );
    expect(redactUrl('/a?token=TEST-SECRET-3&password=TEST-SECRET-4&access_token=TEST-SECRET-5&x=1#frag')).toBe(
      '/a?token=***&password=***&access_token=***&x=1#***'
    );
    // 键名不区分大小写和 - / _；以 key 结尾的参数名也当作凭证
    expect(redactUrl('/a?signature=TEST-SECRET-6&Authorization=TEST-SECRET-7&sort=kept&privateKey=TEST-SECRET-8')).toBe(
      '/a?signature=***&Authorization=***&sort=kept&privateKey=***'
    );
  });

  it('R-02: 解析不了的 URL 整个不输出；空值给空串', async () => {
    const { redactUrl } = await import('../../../shared/utils/session-ended.js');

    expect(redactUrl('http://[::1')).toBe('[unparseable-url]');
    expect(redactUrl('')).toBe('');
    expect(redactUrl(undefined)).toBe('');
  });

  it('R-03: pino 的请求日志（req 序列化器）输出打码后的 URL', async () => {
    const { createLoggerConfig } = await import('../../../shared/utils/pino-config.js');
    const serializeReq = (createLoggerConfig().serializers as { req: (req: unknown) => unknown }).req;

    expect(serializeReq({ method: 'GET', url: '/api/sessions?apiKey=TEST-SECRET-PINO&limit=5' })).toEqual({
      method: 'GET',
      url: '/api/sessions?apiKey=***&limit=5',
    });
    // 没有查询串 / 没有 URL 的请求照旧
    expect(serializeReq({ method: 'POST', url: '/api/login' })).toEqual({ method: 'POST', url: '/api/login' });
    expect(serializeReq({ method: 'POST' })).toEqual({ method: 'POST', url: '' });
  });

  it('R-04: 请求日志落库（request_logs.path）存打码后的路径', async () => {
    const mockCreate = vi.hoisted(() => vi.fn());
    vi.doMock('../../../models/request-log.model.js', () => ({ RequestLogModel: { create: mockCreate } }));
    const hooks: Record<string, (request: unknown, reply: unknown) => Promise<void>> = {};
    const fastify = {
      addHook: (name: string, hook: (request: unknown, reply: unknown) => Promise<void>) => {
        hooks[name] = hook;
      },
    };
    const { default: requestLogger } = await import('../../../middlewares/request-logger.middleware.js');
    (requestLogger as unknown as (app: unknown, opts: unknown) => void)(fastify, {});

    const started = process.hrtime();
    const request = {
      startTime: started,
      method: 'GET',
      url: '/api/files/upload?apiKey=TEST-SECRET-DB&sessionId=s-1',
      ip: '127.0.0.1',
      headers: { 'user-agent': 'test-agent' },
      user: { id: 7 },
      log: { warn: vi.fn(), error: vi.fn() },
    };
    const reply = { statusCode: 200 };
    await hooks.onRequest(request, reply);
    await hooks.onResponse(request, reply);
    vi.doUnmock('../../../models/request-log.model.js');

    expect(mockCreate).toHaveBeenCalledTimes(1);
    const row = mockCreate.mock.calls[0][0];
    expect(JSON.stringify(row)).not.toContain('TEST-SECRET-DB');
    expect(row).toMatchObject({
      user_id: 7,
      method: 'GET',
      path: '/api/files/upload?apiKey=***&sessionId=s-1',
      status_code: 200,
      ip: '127.0.0.1',
    });
  });
});
