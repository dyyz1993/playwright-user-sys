import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import errorHandlerPlugin from '../../../../plugins/error-handler.plugin.js';
// 与生产应用保持同一份 Ajv 配置，否则路由级校验行为和线上不一致
import { ajvOptions } from '../../../../plugins/ajv-options.js';

/**
 * B-08a 造数接口：路由层行为
 * - 注册条件：生产模式默认不注册；ENABLE_E2E_TEST_ROUTES=true 才在生产模式注册
 * - POST /api/admin/test/seed：按字段造数，返回各类新建 id
 * - DELETE /api/admin/test/seed?prefix=…：按前缀清理，缺省 e2e_
 * - 原有 POST /test/sessions、/test/machines 行为不变
 */

vi.mock('../../../../routes/admin-api/authenticate.js', () => ({
  createAuthenticate:
    () =>
    async (request: Record<string, unknown>): Promise<void> => {
      request.user = { id: 1, role: 'admin' };
    },
}));

vi.mock('../../../../services/admin-test.service.js', () => ({
  createTestSessions: vi.fn(async (count: number) =>
    Array.from({ length: count }, (_unused, i) => ({ id: `mock-s-${i + 1}` }))
  ),
  createTestMachines: vi.fn(async (count: number) =>
    Array.from({ length: count }, (_unused, i) => ({ id: `mock-m-${i + 1}` }))
  ),
  seed: vi.fn().mockResolvedValue({
    users: [11, 12],
    machines: ['m-1'],
    sessions: ['s-1', 's-2'],
    creditHistory: [21],
    operationLogs: [31],
  }),
  clearSeeded: vi.fn().mockResolvedValue({
    users: 2,
    machines: 1,
    sessions: 2,
    creditHistory: 2,
    operationLogs: 2,
    files: 2,
  }),
}));

import * as AdminTestService from '../../../../services/admin-test.service.js';
import { seedBodySchema } from '../../../../schemas/admin-api.schema.js';

function buildApp(): FastifyInstance {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  void app.register(errorHandlerPlugin);
  return app;
}

async function registerTestRoutes(app: FastifyInstance): Promise<void> {
  const { adminApiTestRoutes } = await import('../../../../routes/admin-api/test.routes.js');
  await app.register(adminApiTestRoutes);
  await app.ready();
}

function routeLines(app: FastifyInstance): string[] {
  const printed = app.printRoutes({ commonPrefix: false });
  const text = Array.isArray(printed) ? printed.join('\n') : String(printed);
  return text.split('\n');
}

function hasRoute(app: FastifyInstance, method: string, path: string): boolean {
  return routeLines(app).some((line) => line.includes(path) && line.includes(method));
}

const ENV_KEYS = ['NODE_ENV', 'ENABLE_E2E_TEST_ROUTES'] as const;
let savedEnv: Record<(typeof ENV_KEYS)[number], string | undefined>;

beforeEach(() => {
  vi.clearAllMocks();
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe('测试接口注册条件', () => {
  it('非生产模式：原有测试接口与造数接口都注册', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ENABLE_E2E_TEST_ROUTES;

    const app = buildApp();
    await registerTestRoutes(app);

    expect(hasRoute(app, 'POST', '/api/admin/test/sessions')).toBe(true);
    expect(hasRoute(app, 'POST', '/api/admin/test/machines')).toBe(true);
    expect(hasRoute(app, 'POST', '/api/admin/test/seed')).toBe(true);
    expect(hasRoute(app, 'DELETE', '/api/admin/test/seed')).toBe(true);

    await app.close();
  });

  it('生产模式且未设 ENABLE_E2E_TEST_ROUTES：全部测试接口不注册（造数接口 404）', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ENABLE_E2E_TEST_ROUTES;

    const app = buildApp();
    await registerTestRoutes(app);

    expect(hasRoute(app, 'POST', '/api/admin/test/sessions')).toBe(false);
    expect(hasRoute(app, 'POST', '/api/admin/test/machines')).toBe(false);
    expect(hasRoute(app, 'POST', '/api/admin/test/seed')).toBe(false);
    expect(hasRoute(app, 'DELETE', '/api/admin/test/seed')).toBe(false);

    const response = await app.inject({ method: 'POST', url: '/api/admin/test/seed', payload: {} });
    expect(response.statusCode).toBe(404);

    await app.close();
  });

  it('生产模式且 ENABLE_E2E_TEST_ROUTES=true：四个接口都注册', async () => {
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_E2E_TEST_ROUTES = 'true';

    const app = buildApp();
    await registerTestRoutes(app);

    expect(hasRoute(app, 'POST', '/api/admin/test/sessions')).toBe(true);
    expect(hasRoute(app, 'POST', '/api/admin/test/machines')).toBe(true);
    expect(hasRoute(app, 'POST', '/api/admin/test/seed')).toBe(true);
    expect(hasRoute(app, 'DELETE', '/api/admin/test/seed')).toBe(true);

    await app.close();
  });

  it('注册条件在注册时读取环境变量：应用建好之后再设变量、重新注册才生效', async () => {
    // 先以生产模式（不开开关）注册 → 不注册；证明不是 import 时定死
    process.env.NODE_ENV = 'production';
    delete process.env.ENABLE_E2E_TEST_ROUTES;
    const app = buildApp();
    await registerTestRoutes(app);
    expect(hasRoute(app, 'POST', '/api/admin/test/seed')).toBe(false);
    await app.close();

    // 同一进程内改环境变量后再建应用 → 注册
    process.env.ENABLE_E2E_TEST_ROUTES = 'true';
    const app2 = buildApp();
    await registerTestRoutes(app2);
    expect(hasRoute(app2, 'POST', '/api/admin/test/seed')).toBe(true);
    await app2.close();
  });
});

describe('POST /api/admin/test/seed', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    delete process.env.ENABLE_E2E_TEST_ROUTES;
  });

  it('按给定字段造数，返回各类新建的 id', async () => {
    const app = buildApp();
    await registerTestRoutes(app);

    const payload = {
      users: [
        {
          username: 'e2e_r_full',
          password: 'password123',
          role: 'user',
          status: 'active',
          credits: 10,
          email: 'r@example.com',
          created_at: '2026-05-01T00:00:00.000Z',
        },
      ],
      machines: [{ hostname: 'e2e-r-host', ip: '10.9.0.1', status: 'offline' }],
      sessions: [{ user_id: 11, status: 'created' }],
      creditHistory: [{ user_id: 11, action: 'recharge', amount: 5, balance_after: 5 }],
      operationLogs: [{ action: 'login' }],
    };

    const response = await app.inject({ method: 'POST', url: '/api/admin/test/seed', payload });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
    expect(body.data).toEqual({
      users: [11, 12],
      machines: ['m-1'],
      sessions: ['s-1', 's-2'],
      creditHistory: [21],
      operationLogs: [31],
    });

    // 服务层收到的入参：schema 解析后的完整字段；admin_id 缺省取当前登录管理员（id=1）
    expect(AdminTestService.seed).toHaveBeenCalledTimes(1);
    const [serviceBody, adminId] = vi.mocked(AdminTestService.seed).mock.calls[0];
    expect(serviceBody.users[0].username).toBe('e2e_r_full');
    expect(serviceBody.machines[0].ip).toBe('10.9.0.1');
    expect(serviceBody.machines[0].status).toBe('offline');
    expect(serviceBody.machines[0].max_instances).toBe(10);
    expect(serviceBody.sessions[0].status).toBe('created');
    expect(serviceBody.creditHistory[0].action).toBe('recharge');
    // admin_id 在 schema 里可缺省：路由把当前登录管理员 id 作为第二参传给服务层，由服务层补
    expect(serviceBody.operationLogs[0].admin_id).toBeUndefined();
    expect(adminId).toBe(1);

    await app.close();
  });

  it('不传字段时各类数据缺省为空数组，造数仍成功', async () => {
    const app = buildApp();
    await registerTestRoutes(app);

    const response = await app.inject({ method: 'POST', url: '/api/admin/test/seed', payload: {} });
    expect(response.statusCode).toBe(200);

    const [serviceBody] = vi.mocked(AdminTestService.seed).mock.calls[0];
    expect(serviceBody).toEqual({
      users: [],
      machines: [],
      sessions: [],
      creditHistory: [],
      operationLogs: [],
      cloudUsage: [],
      cloudReconciliation: [],
      cloudPricingReset: false,
    });

    await app.close();
  });

  it('会话状态不是六个状态之一时回 400', async () => {
    const app = buildApp();
    await registerTestRoutes(app);

    const response = await app.inject({
      method: 'POST',
      url: '/api/admin/test/seed',
      payload: { sessions: [{ user_id: 1, status: 'busy' }] },
    });

    expect(response.statusCode).toBe(400);
    expect(AdminTestService.seed).not.toHaveBeenCalled();

    await app.close();
  });

  it('机器缺 ip（machines.ip 非空列）回 400 而不是 500', async () => {
    const app = buildApp();
    await registerTestRoutes(app);

    const response = await app.inject({
      method: 'POST',
      url: '/api/admin/test/seed',
      payload: { machines: [{ hostname: 'e2e-no-ip' }] },
    });

    expect(response.statusCode).toBe(400);
    expect(AdminTestService.seed).not.toHaveBeenCalled();

    await app.close();
  });
});

describe('DELETE /api/admin/test/seed', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    delete process.env.ENABLE_E2E_TEST_ROUTES;
  });

  it('缺省按 e2e_ 前缀清理，返回每类删除行数', async () => {
    const app = buildApp();
    await registerTestRoutes(app);

    const response = await app.inject({ method: 'DELETE', url: '/api/admin/test/seed' });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
    expect(body.data).toEqual({
      users: 2,
      machines: 1,
      sessions: 2,
      creditHistory: 2,
      operationLogs: 2,
      files: 2,
    });
    expect(AdminTestService.clearSeeded).toHaveBeenCalledWith('e2e_');

    await app.close();
  });

  it('带 prefix 查询参数时用给定前缀', async () => {
    const app = buildApp();
    await registerTestRoutes(app);

    const response = await app.inject({ method: 'DELETE', url: '/api/admin/test/seed?prefix=smoke_' });

    expect(response.statusCode).toBe(200);
    expect(AdminTestService.clearSeeded).toHaveBeenCalledWith('smoke_');

    await app.close();
  });
});

describe('原有测试接口行为不变（专属验收第 5 条）', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    delete process.env.ENABLE_E2E_TEST_ROUTES;
  });

  it('POST /test/sessions、/test/machines 仍然可用且响应形状不变', async () => {
    const app = buildApp();
    await registerTestRoutes(app);

    const sessionsResponse = await app.inject({
      method: 'POST',
      url: '/api/admin/test/sessions',
      payload: { count: 2, user_id: 1 },
    });
    expect(sessionsResponse.statusCode).toBe(200);
    const sessionsBody = JSON.parse(sessionsResponse.body);
    expect(sessionsBody.success).toBe(true);
    expect(sessionsBody.message).toBe('成功创建 2 个测试会话');
    expect(AdminTestService.createTestSessions).toHaveBeenCalledWith(2, 1);

    const machinesResponse = await app.inject({
      method: 'POST',
      url: '/api/admin/test/machines',
      payload: { count: 3 },
    });
    expect(machinesResponse.statusCode).toBe(200);
    const machinesBody = JSON.parse(machinesResponse.body);
    expect(machinesBody.success).toBe(true);
    expect(machinesBody.message).toBe('成功创建 3 个测试机器');
    expect(AdminTestService.createTestMachines).toHaveBeenCalledWith(3);

    await app.close();
  });
});

// 类型层面的保险：造数入参缺省值与 03-验收标准 3.2 的 SeedData 对齐
describe('seedBodySchema 缺省值', () => {
  it('各类数据缺省为空数组（含云端流水 / 对账）；价目不重置；DELETE 前缀缺省 e2e_', () => {
    expect(seedBodySchema.parse({})).toEqual({
      users: [],
      machines: [],
      sessions: [],
      creditHistory: [],
      operationLogs: [],
      cloudUsage: [],
      cloudReconciliation: [],
      cloudPricingReset: false,
    });
  });
});
