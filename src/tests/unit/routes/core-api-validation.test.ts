import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { ajvOptions } from '../../../plugins/ajv-options.js';
import errorHandlerPlugin from '../../../plugins/error-handler.plugin.js';

/**
 * 面向普通用户的核心 REST 接口（users / sessions / machines）在路由层的输入校验。
 *
 * sessions / machines 的 controller 用桩替换：只验证"请求在到达 controller 之前有没有被拦下"，
 * 校验规则本身见 schemas/core-api-validation.test.ts。
 * users 用的是真实路由 + 真实 controller（只把 model / service 换成桩），因为用户 id 的校验在 controller 里。
 * Fastify 实例必须带生产的 ajvOptions，否则路由校验行为和线上不一致。
 */
type StubReply = { code: (_s: number) => { send: (_b: unknown) => unknown } };
type StubHandler = (_request: unknown, _reply: StubReply) => Promise<unknown>;

const stub = vi.hoisted(() => {
  // 机器详情，字段要齐：路由响应 schema 会按字段序列化
  const machineDetail = {
    id: 'machine-1',
    hostname: 'h',
    ip: '127.0.0.1',
    cpuUsage: 0,
    memoryUsage: 0,
    diskUsage: 0,
    instanceCount: 0,
    maxInstances: 1,
    status: 'online',
    lastSeen: '2026-01-01T00:00:00.000Z',
  };
  const send =
    (status: number, body: unknown): StubHandler =>
    async (_request, reply) =>
      reply.code(status).send(body);
  return {
    getSession: vi.fn(
      send(200, {
        success: true,
        data: {
          id: '3f2b8c64-9d1e-4a7b-8c2d-0e5f6a7b8c9d',
          status: 'created',
          machine_id: null,
          port: null,
          start_time: '2026-01-01T00:00:00.000Z',
          end_time: null,
          disconnected_at: null,
          duration: 0,
          credits_used: 0,
          screenshot_url: null,
          last_activity: null,
          error_message: null,
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
      })
    ),
    releaseSession: vi.fn(send(200, { success: true, data: { id: 'x', status: 'disconnected', duration: 0 } })),
    getUserSessions: vi.fn(
      send(200, { success: true, data: { items: [], total: 0, page: 1, limit: 10, totalPages: 0 } })
    ),
    getAllSessions: vi.fn(
      send(200, { success: true, data: { items: [], total: 0, page: 1, limit: 10, totalPages: 0 } })
    ),
    closeSession: vi.fn(send(200, { success: true, data: { id: 'x', status: 'disconnected', duration: 0 } })),
    getSessionScreenshot: vi.fn(send(200, { success: true, data: { screenshot_url: '/s.png' } })),
    injectFileToSession: vi.fn(send(200, { success: true, message: 'ok' })),
    uploadUrlToSession: vi.fn(send(200, { success: true, message: 'ok' })),
    getMachineById: vi.fn(send(200, { success: true, data: machineDetail })),
    updateMachineStatus: vi.fn(send(200, { success: true, data: machineDetail })),
    getMachineSessions: vi.fn(send(200, { success: true, data: [] })),
    markMachineOffline: vi.fn(send(200, { success: true, data: { id: 'machine-1', status: 'offline' } })),
    restartMachine: vi.fn(send(200, { success: true, message: 'ok', id: 'machine-1' })),
    cleanupOldMachines: vi.fn(send(200, { success: true, message: 'ok', deleted: 0 })),
    deleteMachine: vi.fn(send(200, { success: true, message: 'ok', id: 'machine-1' })),
  };
});

vi.mock('../../../controllers/session.controller.js', () => ({
  default: {
    createSession: vi.fn(),
    getSession: stub.getSession,
    getUserSessions: stub.getUserSessions,
    releaseSession: stub.releaseSession,
    getAllSessions: stub.getAllSessions,
    closeSession: stub.closeSession,
    getSessionScreenshot: stub.getSessionScreenshot,
    injectFileToSession: stub.injectFileToSession,
    uploadUrlToSession: stub.uploadUrlToSession,
  },
}));

vi.mock('../../../controllers/machine.controller.js', () => ({
  default: {
    registerMachine: vi.fn(),
    getAllMachines: vi.fn(),
    refreshMachineStatus: vi.fn(),
    getMachineById: stub.getMachineById,
    updateMachineStatus: stub.updateMachineStatus,
    getMachineSessions: stub.getMachineSessions,
    markMachineOffline: stub.markMachineOffline,
    restartMachine: stub.restartMachine,
    cleanupOldMachines: stub.cleanupOldMachines,
    deleteMachine: stub.deleteMachine,
  },
}));

// --- users：真实的路由 + controller，只把 model / service 换成桩 ---
vi.mock('../../../models/user.model.js', () => ({
  UserModel: {
    findById: vi.fn().mockResolvedValue(null),
    findAll: vi.fn(),
    findByUsername: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    resetApiKey: vi.fn(),
  },
}));

vi.mock('../../../models/operation-log.model.js', () => ({
  OperationLogModel: { create: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: { findActiveSessions: vi.fn().mockResolvedValue([]) },
}));

vi.mock('../../../services/user.service.js', () => ({
  getUserById: vi.fn().mockResolvedValue({ id: 7, username: 'me' }),
  updateUser: vi.fn(),
  resetApiKey: vi.fn().mockResolvedValue('new-key'),
}));

vi.mock('../../../utils/auth.js', () => ({
  verifyPasswordWithMigration: vi.fn().mockResolvedValue({ valid: true, needsMigration: false }),
  hashPassword: vi.fn().mockResolvedValue('hashed'),
}));

async function buildApp(register: (_app: FastifyInstance) => Promise<void>): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  // 认证钩子不在被测范围内：全部放行，并挂上一个已认证的管理员
  for (const hook of ['verifyJWT', 'verifyAdmin', 'verifyApiKey', 'verifyJWTOrApiKey']) {
    app.decorate(hook, async () => {});
  }
  app.decorateRequest('user', undefined as unknown as Record<string, unknown>);
  app.addHook('onRequest', async (request) => {
    request.user = { id: 7, username: 'me', role: 'admin' };
  });
  await app.register(errorHandlerPlugin);
  await register(app);
  await app.ready();
  return app;
}

const UUID = '3f2b8c64-9d1e-4a7b-8c2d-0e5f6a7b8c9d';
const authHeaders = { authorization: 'Bearer t' };
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

async function sessionApp(): Promise<FastifyInstance> {
  const sessionRoutes = (await import('../../../routes/session.routes.js')).default;
  return buildApp(async (a) => {
    a.register(sessionRoutes, { prefix: '/api/sessions' });
  });
}

async function machineApp(): Promise<FastifyInstance> {
  const machineRoutes = (await import('../../../routes/machine.routes.js')).default;
  return buildApp(async (a) => {
    a.register(machineRoutes, { prefix: '/api/machines' });
  });
}

// PUT /api/users/me 的 200 响应要过路由的响应 schema，字段要齐
const storedUser = {
  id: 7,
  username: 'me',
  email: 'a@example.com',
  role: 'user',
  credits: 0,
  webhook_url: null,
  api_key: 'k',
  created_at: new Date('2026-01-01T00:00:00Z'),
};

async function userApp(): Promise<FastifyInstance> {
  const userRoutes = (await import('../../../routes/user.routes.js')).default;
  const service = await import('../../../services/user.service.js');
  const UserModel = (await import('../../../models/user.model.js')).UserModel;
  vi.mocked(service.updateUser).mockReset().mockResolvedValue(storedUser);
  vi.mocked(UserModel.findById).mockReset().mockResolvedValue(null);
  return buildApp(async (a) => {
    a.register(userRoutes, { prefix: '/api/users' });
  });
}

describe('sessions 路由：:id 必须是 uuid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['GET', '/api/sessions/not-a-uuid'],
    ['POST', '/api/sessions/not-a-uuid/release'],
    ['POST', '/api/sessions/not-a-uuid/close'],
    ['GET', '/api/sessions/not-a-uuid/screenshot'],
    ['POST', '/api/sessions/not-a-uuid/inject-file'],
    ['POST', '/api/sessions/not-a-uuid/upload-url'],
    // 已知坏样本：集成测试里用来表示"不存在的会话"的字符串，以前会落到 404
    ['POST', '/api/sessions/non-existent-id/inject-file'],
  ])('%s %s → 400，controller 不会被调用', async (method, url) => {
    const app = await sessionApp();
    const res = await app.inject({ method: method as Method, url, headers: authHeaders });

    expect(res.statusCode).toBe(400);
    const body = res.json() as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(body.error).toContain('请求参数验证失败');
    for (const fn of Object.values(stub)) expect(fn).not.toHaveBeenCalled();
  });

  it('合法 uuid 放行到 controller（200）', async () => {
    const app = await sessionApp();
    const res = await app.inject({ method: 'GET', url: `/api/sessions/${UUID}`, headers: authHeaders });
    expect(res.statusCode).toBe(200);
    expect(stub.getSession).toHaveBeenCalledTimes(1);
  });
});

describe('sessions 路由：列表 query 与文件注入 body', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // 原行为（session-queries.model.ts）：非法的 sort / order 不报错，回落默认值；order 大小写不敏感
  it('非法 sort / order 按原行为夹紧：请求照常放行（200）', async () => {
    const app = await sessionApp();
    for (const url of [
      '/api/sessions?sort=password&order=sideways',
      '/api/sessions/admin/all?sort=id;DROP%20TABLE%20sessions&order=ASCENDING',
      '/api/sessions?page=abc&limit=99999',
      '/api/sessions/admin/all?sort=duration&order=ASC&page=3&limit=5',
    ]) {
      const res = await app.inject({ method: 'GET', url, headers: authHeaders });
      expect(res.statusCode, url).toBe(200);
    }
  });

  // model 的 findByUserId / findAll 不按 status 过滤：这个参数不生效，但也不应该因为取值报错（与加校验前一致）
  it('status 参数不生效也不报错', async () => {
    const app = await sessionApp();
    for (const url of ['/api/sessions?status=active', '/api/sessions/admin/all?status=all']) {
      const res = await app.inject({ method: 'GET', url, headers: authHeaders });
      expect(res.statusCode, url).toBe(200);
    }
    expect(stub.getUserSessions).toHaveBeenCalledTimes(1);
    expect(stub.getAllSessions).toHaveBeenCalledTimes(1);
  });

  it('page / limit / sort / order 与 status 同时出现时照常放行', async () => {
    const app = await sessionApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/sessions?page=2&limit=5&sort=duration&order=asc&status=connected',
      headers: authHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(stub.getUserSessions).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['inject-file', {}],
    ['inject-file', { machineFilePath: 'data/temp/a.txt' }],
    // 已知坏样本：selector 是数组
    ['inject-file', { machineFilePath: 'data/temp/a.txt', selector: ['#a', '#b'] }],
    ['upload-url', { url: 'https://example.com/a.pdf' }],
    ['upload-url', { url: 'not-a-url', selector: '#a' }],
    ['upload-url', { url: 'https://example.com/a.pdf', selector: '#a', downloadTimeout: -1 }],
  ])('%s body %j → 400', async (route, payload) => {
    const app = await sessionApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/sessions/${UUID}/${route}`,
      headers: authHeaders,
      payload,
    });
    expect(res.statusCode).toBe(400);
    expect(stub.injectFileToSession).not.toHaveBeenCalled();
    expect(stub.uploadUrlToSession).not.toHaveBeenCalled();
  });

  it('inject-file / upload-url 合法 body 放行', async () => {
    const app = await sessionApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/sessions/${UUID}/inject-file`,
      headers: authHeaders,
      payload: { machineFilePath: 'data/temp/a.txt', selector: '#a', frameSelector: '#f' },
    });
    expect(res.statusCode).toBe(200);
    const res2 = await app.inject({
      method: 'POST',
      url: `/api/sessions/${UUID}/upload-url`,
      headers: authHeaders,
      payload: { url: 'https://example.com/a.pdf', selector: '#a', filename: 'a.pdf', downloadTimeout: 5000 },
    });
    expect(res2.statusCode).toBe(200);
  });
});

describe('machines 路由：:id 与 cleanup body', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['PUT', '/api/machines/x%2F..%2F..%2Fetc/status'],
    ['GET', '/api/machines/a%20b'],
    ['GET', '/api/machines/m1%3Brm%20-rf'],
    ['POST', '/api/machines/m1%0A/restart'],
    ['DELETE', `/api/machines/${'a'.repeat(65)}`],
  ])('%s %s → 400', async (method, url) => {
    const app = await machineApp();
    const res = await app.inject({
      method: method as Method,
      url,
      headers: authHeaders,
      ...(method === 'PUT' ? { payload: { cpuUsage: 1, memoryUsage: 1, diskUsage: 1 } } : {}),
    });
    expect(res.statusCode).toBe(400);
    for (const fn of Object.values(stub)) expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    ['PUT', '/api/machines/machine-1_2/status'],
    ['GET', '/api/machines/machine-1_2'],
    ['GET', '/api/machines/machine-1_2/sessions'],
    ['POST', '/api/machines/machine-1_2/offline'],
    ['POST', '/api/machines/machine-1_2/restart'],
    ['DELETE', '/api/machines/machine-1_2'],
  ])('%s %s（合法 id）→ 200', async (method, url) => {
    const app = await machineApp();
    const res = await app.inject({
      method: method as Method,
      url,
      headers: authHeaders,
      ...(method === 'PUT' ? { payload: { cpuUsage: 1, memoryUsage: 1, diskUsage: 1 } } : {}),
      // DELETE 也得带一个 JSON body：这条路由的 body schema 是 type: object，不带 body 会被判 400（改之前的手写 schema 就是这样）
      ...(method === 'DELETE' ? { payload: {} } : {}),
    });
    expect(res.statusCode).toBe(200);
  });

  // 注：daysThreshold: '30'（字符串）不在此列：路由层的 Ajv 会先把数字串转成数字（改之前也是这样），照样 200
  it.each([[0], [-1], [366], [1.5]])(
    'POST /api/machines/cleanup daysThreshold=%j → 400（以前类型不对会走到 500）',
    async (daysThreshold) => {
      const app = await machineApp();
      const res = await app.inject({
        method: 'POST',
        url: '/api/machines/cleanup',
        headers: authHeaders,
        payload: { daysThreshold },
      });
      expect(res.statusCode).toBe(400);
      const body = res.json() as { success: boolean };
      expect(body.success).toBe(false);
      expect(stub.cleanupOldMachines).not.toHaveBeenCalled();
    }
  );

  it('cleanup 合法值照常成功', async () => {
    const app = await machineApp();
    for (const payload of [{ daysThreshold: 1 }, { daysThreshold: 365 }, {}]) {
      const res = await app.inject({ method: 'POST', url: '/api/machines/cleanup', headers: authHeaders, payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(200);
    }
  });
});

describe('users 路由（真实 handler）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([['javascript:alert(1)'], ['ftp://example.com/x'], ['not a url']])(
    'PUT /api/users/me webhook_url=%s → 400，不会落库',
    async (webhook_url) => {
      const app = await userApp();
      const res = await app.inject({
        method: 'PUT',
        url: '/api/users/me',
        headers: authHeaders,
        payload: { webhook_url },
      });
      expect(res.statusCode).toBe(400);
      const body = res.json() as { success: boolean };
      expect(body.success).toBe(false);
      expect((await import('../../../services/user.service.js')).updateUser).not.toHaveBeenCalled();
    }
  );

  it('PUT /api/users/me email 格式不对 → 400', async () => {
    const app = await userApp();
    const res = await app.inject({
      method: 'PUT',
      url: '/api/users/me',
      headers: authHeaders,
      payload: { email: 'nope' },
    });
    expect(res.statusCode).toBe(400);
    expect((await import('../../../services/user.service.js')).updateUser).not.toHaveBeenCalled();
  });

  it('PUT /api/users/me 合法请求照常成功；空串表示清空（归一成 null）', async () => {
    const app = await userApp();
    const service = (await import('../../../services/user.service.js')).updateUser;

    const res = await app.inject({
      method: 'PUT',
      url: '/api/users/me',
      headers: authHeaders,
      payload: { email: 'b@example.com', webhook_url: 'https://hooks.example.com/t' },
    });
    expect(res.statusCode).toBe(200);
    expect(service).toHaveBeenLastCalledWith(7, { email: 'b@example.com', webhook_url: 'https://hooks.example.com/t' });
    // api_key 不再随 PUT /api/users/me 的响应下发（F-13：旧个人资料页已下线）
    const body = res.json() as { data: Record<string, unknown> };
    expect(body.data).not.toHaveProperty('api_key');

    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/users/me',
      headers: authHeaders,
      payload: { email: '', webhook_url: '' },
    });
    expect(cleared.statusCode).toBe(200);
    expect(service).toHaveBeenLastCalledWith(7, { email: null, webhook_url: null });
  });

  it.each([
    ['新密码太短', { current_password: 'OldPass1', new_password: 'Aa1' }],
    ['新密码没有大写字母', { current_password: 'OldPass1', new_password: 'newpass123' }],
    ['缺少当前密码', { new_password: 'NewPass123' }],
    ['当前密码是空串', { current_password: '', new_password: 'NewPass123' }],
  ])('PUT /api/users/me/password %s → 400', async (_name, payload) => {
    const app = await userApp();
    const res = await app.inject({ method: 'PUT', url: '/api/users/me/password', headers: authHeaders, payload });
    expect(res.statusCode).toBe(400);
    expect((await import('../../../utils/auth.js')).hashPassword).not.toHaveBeenCalled();
  });

  it('PUT /api/users/me/password 合法请求照常成功', async () => {
    const app = await userApp();
    const res = await app.inject({
      method: 'PUT',
      url: '/api/users/me/password',
      headers: authHeaders,
      payload: { current_password: 'OldPass1', new_password: 'NewPass123' },
    });
    expect(res.statusCode).toBe(200);
    expect((await import('../../../services/user.service.js')).updateUser).toHaveBeenCalledWith(7, {
      password: 'hashed',
    });
  });

  it('非数字 / 非正的用户 id → 400「无效的用户 ID」，不会查库', async () => {
    const app = await userApp();
    const UserModel = (await import('../../../models/user.model.js')).UserModel;
    const cases: Array<[Method, string]> = [
      ['GET', '/api/users/abc'],
      ['PUT', '/api/users/abc'],
      ['POST', '/api/users/0/reset-api-key'],
      ['DELETE', '/api/users/-1'],
    ];
    for (const [method, url] of cases) {
      const res = await app.inject({ method, url, headers: authHeaders, ...(method === 'PUT' ? { payload: {} } : {}) });
      expect(res.statusCode, url).toBe(400);
      const body = res.json() as { error: string };
      expect(body.error, url).toBe('无效的用户 ID');
    }
    expect(UserModel.findById).not.toHaveBeenCalled();
  });

  it('数字 id 查不到用户 → 404（"不存在"语义不变）', async () => {
    const app = await userApp();
    const res = await app.inject({ method: 'GET', url: '/api/users/123456', headers: authHeaders });
    expect(res.statusCode).toBe(404);
  });
});
