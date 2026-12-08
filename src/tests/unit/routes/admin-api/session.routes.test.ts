import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
// 与生产应用保持同一份 Ajv 配置和错误处理器，否则路由级校验的行为和文案与线上不一致
import { ajvOptions } from '../../../../plugins/ajv-options.js';
import errorHandlerPlugin from '../../../../plugins/error-handler.plugin.js';

const mockAuth = vi.hoisted(() => ({ behavior: 'reject' as 'reject' | 'pass' }));

vi.mock('../../../../routes/admin-api/authenticate.js', () => ({
  createAuthenticate: () => async (request: Record<string, unknown>, reply: Record<string, unknown>) => {
    if (mockAuth.behavior === 'reject') {
      return reply.status(401).send({ success: false, error: '未授权' });
    }
    request.user = { id: 1, role: 'admin' };
  },
}));

// 服务层打桩：这里只测路由层的入参校验与透传，不碰真实数据库
const mockSessionService = vi.hoisted(() => ({
  listSessions: vi.fn(),
  getSessionDetail: vi.fn(),
  batchReleaseSessions: vi.fn(),
  getUserSessions: vi.fn(),
  getSessionStats: vi.fn(),
  refreshSessionStatus: vi.fn(),
  findUserById: vi.fn(),
}));

vi.mock('../../../../services/admin-session.service.js', () => mockSessionService);

function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  app.decorate('verifyJWT', async () => {});
  app.decorateRequest('user', undefined as unknown as Record<string, unknown>);
  app.register(errorHandlerPlugin);

  return import('../../../../routes/admin-api/session.routes.js').then((mod) => {
    app.register(mod.adminApiSessionRoutes);
    return app.ready().then(() => app);
  });
}

describe('admin-api session routes - auth enforcement', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockAuth.behavior = 'reject';
    app = await buildApp();
  });

  it('GET /api/admin/sessions should require auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/sessions' });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/admin/sessions/stats should require auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/sessions/stats' });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/admin/sessions/:id should require auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/sessions/test-session-id' });
    expect(res.statusCode).toBe(401);
  });

  it('POST /api/admin/sessions/batch-release should require auth', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/sessions/batch-release',
      payload: { sessionIds: ['s1'] },
    });
    expect(res.statusCode).toBe(401);
  });

  it('POST /api/admin/sessions/refresh-status should require auth', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/sessions/refresh-status',
      payload: {},
    });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/admin/users/:id/sessions should require auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/users/1/sessions' });
    expect(res.statusCode).toBe(401);
  });
});

describe('admin-api session routes - batch-release validation', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockAuth.behavior = 'pass';
    app = await buildApp();
  });

  it('POST /api/admin/sessions/batch-release should reject empty sessionIds', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/sessions/batch-release',
      payload: { sessionIds: [] },
    });

    expect(res.statusCode).toBe(400);
    const payload = res.json();
    expect(payload.success).toBe(false);
  });
});

describe('admin-api session routes - search / machineId 参数透传（B-04）', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockAuth.behavior = 'pass';
    mockSessionService.listSessions.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
      totalPages: 0,
    });
    app = await buildApp();
  });

  it('search 和 machineId 透传给服务层', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/sessions?search=abc&machineId=machine-1' });
    expect(res.statusCode).toBe(200);
    expect(mockSessionService.listSessions).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'abc', machineId: 'machine-1' })
    );
  });

  it('search 超过 64 个字符 → 400', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/admin/sessions?search=${'k'.repeat(65)}` });
    expect(res.statusCode).toBe(400);
    expect(mockSessionService.listSessions).not.toHaveBeenCalled();
  });

  it('search 全空格按不传处理（trim 后不透传空串）', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/sessions?search=%20%20%20' });
    expect(res.statusCode).toBe(200);
    expect(mockSessionService.listSessions).toHaveBeenCalledWith(
      expect.not.objectContaining({ search: expect.anything() })
    );
  });

  it('sort=updated_at 继续可用', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/sessions?sort=updated_at&order=desc' });
    expect(res.statusCode).toBe(200);
    expect(mockSessionService.listSessions).toHaveBeenCalledWith(
      expect.objectContaining({ sort: 'updated_at', order: 'desc' })
    );
  });
});
