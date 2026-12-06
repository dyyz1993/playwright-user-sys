import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ajvOptions } from '../../../plugins/ajv-options.js';
import errorHandlerPlugin from '../../../plugins/error-handler.plugin.js';
import { clientIpSchema, demoSessionBodySchema, demoSessionIdParamSchema } from '../../../schemas/demo.schema.js';

/** demo 接口无鉴权：入参全部走 Zod（params / body / x-forwarded-for） */

const mockCreateSession = vi.hoisted(() => vi.fn());
const mockGetSessionStatus = vi.hoisted(() => vi.fn());
const mockRefreshActivity = vi.hoisted(() => vi.fn());
const mockReleaseSession = vi.hoisted(() => vi.fn());
const mockGetActiveCount = vi.hoisted(() => vi.fn());
const mockGetMaxSessions = vi.hoisted(() => vi.fn());

vi.mock('../../../services/demo.service.js', () => ({
  DemoService: class {
    initialize = vi.fn();
    createSession = mockCreateSession;
    getSessionStatus = mockGetSessionStatus;
    refreshActivity = mockRefreshActivity;
    releaseSession = mockReleaseSession;
    getActiveCount = mockGetActiveCount;
    getMaxSessions = mockGetMaxSessions;
  },
}));

const GOOD_UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  await app.register(errorHandlerPlugin);
  await app.register((await import('../../../routes/demo.routes.js')).default);
  await app.ready();
  return app;
}

describe('demo.schema - schema 直测', () => {
  it('demoSessionIdParamSchema / demoSessionBodySchema 只接受 uuid', () => {
    expect(demoSessionIdParamSchema.safeParse({ id: GOOD_UUID }).success).toBe(true);
    expect(demoSessionBodySchema.safeParse({ sessionId: GOOD_UUID }).success).toBe(true);
    for (const bad of ['abc', '../../x', '', '3f2504e0-4f89-41d3-9a0c-0305e82c330']) {
      expect(demoSessionIdParamSchema.safeParse({ id: bad }).success).toBe(false);
      expect(demoSessionBodySchema.safeParse({ sessionId: bad }).success).toBe(false);
    }
    expect(demoSessionBodySchema.safeParse({}).success).toBe(false);
    expect(demoSessionBodySchema.safeParse(null).success).toBe(false);
  });

  it('clientIpSchema：每一段都必须是合法 IP，取第一段', () => {
    expect(clientIpSchema.parse('203.0.113.5')).toBe('203.0.113.5');
    expect(clientIpSchema.parse(' 203.0.113.5 , 10.0.0.1')).toBe('203.0.113.5');
    expect(clientIpSchema.parse('2001:db8::1')).toBe('2001:db8::1');
    for (const bad of ['unknown', '203.0.113.5, evil', '203.0.113.5,,10.0.0.1', '<script>', '203.0.113.5:8080']) {
      expect(clientIpSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe('demo.routes - 路由级（app.inject）', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockCreateSession.mockResolvedValue({
      sessionId: GOOD_UUID,
      demoApiKey: 'k',
      expiresAt: new Date(),
      maxDuration: 300,
    });
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET /api/demo/session/:id/status', () => {
    it('已知坏样本：id 不是 uuid → 404 会话不存在（原行为），不是 500', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/demo/session/not-a-uuid/status' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ success: false, error: '会话不存在' });
      expect(mockGetSessionStatus).not.toHaveBeenCalled();
    });

    it('合法 uuid → 查到状态', async () => {
      mockGetSessionStatus.mockReturnValue({ lastActivity: 'now' });
      const res = await app.inject({ method: 'GET', url: `/api/demo/session/${GOOD_UUID}/status` });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.sessionId).toBe(GOOD_UUID);
    });
  });

  describe('POST /api/demo/activity', () => {
    it('已知坏样本：缺少 sessionId → 400', async () => {
      const res = await app.inject({ method: 'POST', url: '/api/demo/activity', payload: {} });
      expect(res.statusCode).toBe(400);
      expect(mockRefreshActivity).not.toHaveBeenCalled();
    });

    it('已知坏样本：sessionId 不是 uuid → 400', async () => {
      const res = await app.inject({ method: 'POST', url: '/api/demo/activity', payload: { sessionId: 'abc' } });
      expect(res.statusCode).toBe(400);
      expect(mockRefreshActivity).not.toHaveBeenCalled();
    });

    it('合法 → 200', async () => {
      mockRefreshActivity.mockReturnValue(true);
      const res = await app.inject({
        method: 'POST',
        url: '/api/demo/activity',
        payload: { sessionId: GOOD_UUID },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true, data: { refreshed: true } });
    });
  });

  describe('DELETE /api/demo/session', () => {
    it('已知坏样本：空请求体 → 400，不释放会话', async () => {
      const res = await app.inject({ method: 'DELETE', url: '/api/demo/session' });
      expect(res.statusCode).toBe(400);
      expect(mockReleaseSession).not.toHaveBeenCalled();
    });

    it('已知坏样本：sessionId 不是 uuid → 400', async () => {
      const res = await app.inject({ method: 'DELETE', url: '/api/demo/session', payload: { sessionId: 1 } });
      expect(res.statusCode).toBe(400);
      expect(mockReleaseSession).not.toHaveBeenCalled();
    });

    it('合法 → 200', async () => {
      mockReleaseSession.mockResolvedValue(undefined);
      const res = await app.inject({ method: 'DELETE', url: '/api/demo/session', payload: { sessionId: GOOD_UUID } });
      expect(res.statusCode).toBe(200);
      expect(mockReleaseSession).toHaveBeenCalledWith(GOOD_UUID);
    });
  });

  describe('POST /api/demo/session', () => {
    it('合法请求 → 201，IP 取 request.ip', async () => {
      const res = await app.inject({ method: 'POST', url: '/api/demo/session' });
      expect(res.statusCode).toBe(201);
      expect(mockCreateSession).toHaveBeenCalledWith('127.0.0.1');
    });

    it('所有机器满员 / 都过载（issue #100）→ 按「人数较多」处理：503 + Retry-After', async () => {
      for (const name of ['NoCapacityError', 'AllMachinesOverloadedError']) {
        vi.clearAllMocks();
        mockCreateSession.mockRejectedValue(Object.assign(new Error('capacity'), { name, retryAfterMs: 30000 }));

        const res = await app.inject({ method: 'POST', url: '/api/demo/session' });

        expect(res.statusCode, name).toBe(503);
        expect(res.headers['retry-after'], name).toBe('30');
        expect(res.json()).toEqual({ success: false, error: 'capacity' });
      }
    });

    it('其它错误仍然回 500、不带 Retry-After（不回归）', async () => {
      mockCreateSession.mockRejectedValue(new Error('boom'));

      const res = await app.inject({ method: 'POST', url: '/api/demo/session' });

      expect(res.statusCode).toBe(500);
      expect(res.headers['retry-after']).toBeUndefined();
    });
  });

  describe('GET /demo', () => {
    it('页面真实渲染：200 + text/html（模板文件找不到时这里是 500）', async () => {
      const res = await app.inject({ method: 'GET', url: '/demo' });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.body).toContain('远程浏览器体验');
    });

    it('模板目录交给 resolveViewsDir 按运行时布局解析（单测跑在源码布局上，会掩盖按 dist 算错路径的问题）', () => {
      const routeSource = readFileSync(join(process.cwd(), 'src', 'routes', 'demo.routes.ts'), 'utf-8');

      expect(routeSource).toContain('resolveViewsDir(');
      expect(routeSource).not.toContain("path.join(__dirname, '..', 'views')");
    });
  });
});
