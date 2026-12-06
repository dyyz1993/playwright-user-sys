import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import { ajvOptions } from '../../../plugins/ajv-options.js';
import errorHandlerPlugin from '../../../plugins/error-handler.plugin.js';
import { apiKeySchema, cdpSessionIdParamSchema, hostHeaderSchema } from '../../../schemas/cdp.schema.js';

/**
 * CDP 兼容端点没有鉴权钩子，API Key 在 query 或 header 里；
 * host 头会被拼进 webSocketDebuggerUrl 回给客户端，必须校验。
 */

const mockFindByApiKey = vi.hoisted(() => vi.fn());
vi.mock('../../../models/user.model.js', () => ({
  UserModel: { findByApiKey: mockFindByApiKey },
}));

const mockGetAllByUserId = vi.hoisted(() => vi.fn());
const mockFindById = vi.hoisted(() => vi.fn());
vi.mock('../../../models/session/index.js', () => ({
  SessionModel: { getAllByUserId: mockGetAllByUserId, findById: mockFindById },
}));

const mockCreateBrowserSession = vi.hoisted(() => vi.fn());
const mockReleaseSession = vi.hoisted(() => vi.fn());
vi.mock('../../../services/session.service.js', () => ({
  createBrowserSession: mockCreateBrowserSession,
  releaseSession: mockReleaseSession,
}));

// 不配置公网地址，才会走到"用 host 头拼 ws 地址"的分支
vi.mock('../../../config/env.js', () => ({
  env: { PORT: 3000 },
}));

const GOOD_UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const API_KEY = '11111111-2222-3333-4444-555555555555';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  await app.register(errorHandlerPlugin);
  await app.register((await import('../../../routes/cdp.routes.js')).default);
  await app.ready();
  return app;
}

describe('cdp.schema - schema 直测', () => {
  it('apiKeySchema：非空、最长 256', () => {
    expect(apiKeySchema.safeParse(API_KEY).success).toBe(true);
    expect(apiKeySchema.safeParse('a'.repeat(256)).success).toBe(true);
    expect(apiKeySchema.safeParse('').success).toBe(false);
    expect(apiKeySchema.safeParse('a'.repeat(257)).success).toBe(false);
  });

  it('hostHeaderSchema：只放行 host[:port] 字符集', () => {
    for (const good of ['localhost:3000', 'example.com', '127.0.0.1:9222', '[::1]:3000', 'a-b.c-d']) {
      expect(hostHeaderSchema.safeParse(good).success, good).toBe(true);
    }
    for (const bad of ['evil.com\r\nX-Injected: 1', 'evil.com/x', 'evil.com?x=1', '', 'e v i l', '中文']) {
      expect(hostHeaderSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('cdpSessionIdParamSchema 只接受 uuid', () => {
    expect(cdpSessionIdParamSchema.safeParse({ sessionId: GOOD_UUID }).success).toBe(true);
    for (const bad of ['abc', '../x', '', '3f2504e0-4f89-41d3-9a0c-0305e82c330']) {
      expect(cdpSessionIdParamSchema.safeParse({ sessionId: bad }).success).toBe(false);
    }
  });
});

describe('cdp.routes - 路由级（app.inject）', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockFindByApiKey.mockResolvedValue({ id: 7, username: 'u', status: 'active' });
    mockCreateBrowserSession.mockResolvedValue({ sessionId: GOOD_UUID });
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET /json/version', () => {
    it('不带 API Key → 只回版本信息（原行为）', async () => {
      const res = await app.inject({ method: 'GET', url: '/json/version' });
      expect(res.statusCode).toBe(200);
      expect(res.json().webSocketDebuggerUrl).toBeUndefined();
    });

    it('已知坏样本：host 头带换行 / 斜杠 → 不原样回显，回退到 localhost 默认值', async () => {
      for (const host of ['evil.com\r\nX-Injected: 1', 'evil.com/ws/connect?x=', 'a b']) {
        const res = await app.inject({
          method: 'GET',
          url: '/json/version',
          headers: { host, 'x-api-key': API_KEY },
          remoteAddress: '127.0.0.1',
        });
        expect(res.statusCode, JSON.stringify(host)).toBe(200);
        const body = res.body;
        expect(body).not.toContain('X-Injected');
        expect(body).not.toContain('evil.com');
        expect(res.json().webSocketDebuggerUrl).toBe(
          `ws://localhost:3000/ws/connect?sessionId=${GOOD_UUID}&apiKey=${API_KEY}`
        );
      }
    });

    it('合法 host → 原样使用', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/json/version',
        headers: { host: 'browser.example.com:9222', 'x-api-key': API_KEY },
      });
      expect(res.json().webSocketDebuggerUrl).toBe(
        `ws://browser.example.com:9222/ws/connect?sessionId=${GOOD_UUID}&apiKey=${API_KEY}`
      );
    });
  });

  describe('API Key', () => {
    it('已知坏样本：超过 256 字符的 key → 400 Invalid API Key，不查库', async () => {
      const res = await app.inject({ method: 'GET', url: `/json/list?apiKey=${'a'.repeat(300)}` });
      expect(res.statusCode).toBe(400);
      expect(mockFindByApiKey).not.toHaveBeenCalled();
    });

    it('已知坏样本：header 里超过 256 字符的 key → 400', async () => {
      const res = await app.inject({ method: 'GET', url: '/json/list', headers: { 'x-api-key': 'a'.repeat(300) } });
      expect(res.statusCode).toBe(400);
      expect(mockFindByApiKey).not.toHaveBeenCalled();
    });

    it('没带 key → 401 API Key required（原行为）', async () => {
      const res = await app.inject({ method: 'GET', url: '/json/list' });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual([{ error: 'API Key required' }]);
    });

    it('GET /json/list：host 非法时列表里的地址同样回退', async () => {
      mockGetAllByUserId.mockResolvedValue([{ id: GOOD_UUID, status: 'connected' }]);
      const res = await app.inject({
        method: 'GET',
        url: '/json/list',
        headers: { host: 'evil.com/path', 'x-api-key': API_KEY },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain('evil.com');
    });
  });

  describe('暂时不可用（所有机器满员 / 都过载）→ 503 + Retry-After（issue #100）', () => {
    /** session.service 在本文件里是 mock：按真实错误类的形状造（类名 + retryAfterMs） */
    function capacityError(name: string) {
      return Object.assign(new Error('capacity'), { name, retryAfterMs: 30000 });
    }

    it.each([
      ['GET /json/version', '/json/version', 'GET'],
      ['PUT /json/new', '/json/new', 'PUT'],
    ])('%s：NoCapacityError / AllMachinesOverloadedError 都回 503，带 Retry-After', async (_label, url, method) => {
      for (const name of ['NoCapacityError', 'AllMachinesOverloadedError']) {
        vi.clearAllMocks();
        mockCreateBrowserSession.mockRejectedValue(capacityError(name));

        const res = await app.inject({ method: method as 'GET', url, headers: { 'x-api-key': API_KEY } });

        expect(res.statusCode, name).toBe(503);
        expect(res.headers['retry-after'], name).toBe('30');
        expect(res.json()).toEqual({ error: 'capacity' });
      }
    });

    it('已知坏样本：其它错误仍然回 500、不带 Retry-After（不回归）', async () => {
      mockCreateBrowserSession.mockRejectedValue(new Error('boom'));

      const res = await app.inject({ method: 'GET', url: '/json/version', headers: { 'x-api-key': API_KEY } });

      expect(res.statusCode).toBe(500);
      expect(res.headers['retry-after']).toBeUndefined();
    });
  });

  describe('GET /json/close/:sessionId', () => {
    it('已知坏样本：sessionId 不是 uuid → 404 Session not found（原行为）', async () => {
      const res = await app.inject({ method: 'GET', url: '/json/close/not-a-uuid', headers: { 'x-api-key': API_KEY } });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Session not found' });
      expect(mockFindById).not.toHaveBeenCalled();
    });

    it('合法 uuid：不是自己的会话 → 403（原行为）', async () => {
      mockFindById.mockResolvedValue({ id: GOOD_UUID, user_id: 99, machine_id: null });
      const res = await app.inject({
        method: 'GET',
        url: `/json/close/${GOOD_UUID}`,
        headers: { 'x-api-key': API_KEY },
      });
      expect(res.statusCode).toBe(403);
    });
  });
});
