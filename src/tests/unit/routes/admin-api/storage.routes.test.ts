import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
// 与生产应用保持同一份 Ajv 配置和错误处理器，否则路由级校验的行为和文案与线上不一致
import { ajvOptions } from '../../../../plugins/ajv-options.js';
import errorHandlerPlugin from '../../../../plugins/error-handler.plugin.js';

const mockAuth = vi.hoisted(() => ({ behavior: 'reject' as 'reject' | 'pass' }));

const mockAdminStorage = vi.hoisted(() => ({
  getStorageStats: vi.fn(),
  cleanupUserData: vi.fn(),
  cleanupAllOldData: vi.fn(),
  getSystemStorageStats: vi.fn(),
}));

// B-09 起服务走机器端汇总（会加载机器模型与 gRPC 连接管理器），路由契约测试把它整体 mock 掉
vi.mock('../../../../services/admin-storage.service.js', () => mockAdminStorage);

vi.mock('../../../../routes/admin-api/authenticate.js', () => ({
  createAuthenticate: () => async (request: Record<string, unknown>, reply: Record<string, unknown>) => {
    if (mockAuth.behavior === 'reject') {
      return reply.status(401).send({ success: false, error: '未授权' });
    }
    request.user = { id: 1, role: 'admin' };
  },
}));

function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  app.decorate('verifyJWT', async () => {});
  app.decorateRequest('user', undefined as unknown as Record<string, unknown>);
  app.register(errorHandlerPlugin);

  return import('../../../../routes/admin-api/storage.routes.js').then((mod) => {
    app.register(mod.adminApiStorageRoutes);
    return app.ready().then(() => app);
  });
}

describe('admin-api storage routes - auth enforcement', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockAuth.behavior = 'reject';
    app = await buildApp();
  });

  it('GET /api/admin/storage/stats should require auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/storage/stats' });
    expect(res.statusCode).toBe(401);
  });

  it('POST /api/admin/storage/cleanup should require auth', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/cleanup',
      payload: { userIds: [1], type: 'all' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('POST /api/admin/storage/cleanup-all should require auth', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/cleanup-all',
      payload: { days: 30 },
    });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/admin/storage/system-stats should require auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/storage/system-stats' });
    expect(res.statusCode).toBe(401);
  });
});

describe('admin-api storage routes - cleanup validation', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockAuth.behavior = 'pass';
    app = await buildApp();
  });

  it('POST /api/admin/storage/cleanup should reject empty userIds', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/cleanup',
      payload: { userIds: [], type: 'all' },
    });

    expect(res.statusCode).toBe(400);
  });

  it('POST /api/admin/storage/cleanup should reject invalid type', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/cleanup',
      payload: { userIds: [1], type: 'invalid' },
    });

    expect([400, 500]).toContain(res.statusCode);
  });
});

describe('admin-api storage routes - B-09 响应 schema 契约（新字段全部 optional）', () => {
  const oldShapeUser = {
    userId: 7,
    username: 'alice',
    sessionsSize: 0,
    sharedSize: 0,
    totalSize: 0,
    sessionsCount: 0,
    isOverLimit: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('旧的行形状（不带新字段）依然合法：旧客户端 / 旧后端行为不变', async () => {
    const { storageStatsUserSchema, storageStatsResponseDataSchema } =
      await import('../../../../routes/admin-api/storage.routes.js');

    expect(storageStatsUserSchema.safeParse(oldShapeUser).success).toBe(true);
    expect(
      storageStatsResponseDataSchema.safeParse({ users: [oldShapeUser], total: 1, page: 1, limit: 20 }).success
    ).toBe(true);
  });

  it('新字段出现时合法；sharedLastModified 可为 null（没有共享目录）', async () => {
    const { storageStatsUserSchema, storageStatsResponseDataSchema } =
      await import('../../../../routes/admin-api/storage.routes.js');

    const newRow = {
      ...oldShapeUser,
      machines: [{ machineId: 'machine-1', machineName: 'one', sessionsSize: 1, sharedSize: 2 }],
      sharedLastModified: null,
    };
    const parsed = storageStatsUserSchema.safeParse(newRow);
    expect(parsed.success).toBe(true);
    expect(
      storageStatsResponseDataSchema.safeParse({ users: [newRow], total: 1, page: 1, limit: 20, offlineMachines: 2 })
        .success
    ).toBe(true);
  });

  it('生成的 JSON Schema 里新字段不在 required 数组（旧客户端拿不到时行为不变）', async () => {
    const { zodToJsonSchema } = await import('../../../../utils/json-schema.js');
    const { storageStatsUserSchema, storageCleanupResponseDataSchema } =
      await import('../../../../routes/admin-api/storage.routes.js');

    const userJson = zodToJsonSchema(storageStatsUserSchema) as { required?: string[] };
    expect(userJson.required).not.toContain('machines');
    expect(userJson.required).not.toContain('sharedLastModified');

    const cleanupJson = zodToJsonSchema(storageCleanupResponseDataSchema) as { required?: string[] };
    expect(cleanupJson.required).toEqual(expect.arrayContaining(['cleanedUsers', 'freedSpace', 'details']));
    expect(cleanupJson.required).not.toContain('skippedMachines');
    expect(cleanupJson.required).not.toContain('activeSkipped');
  });

  it('清理接口：旧的响应形状（不带 skippedMachines / activeSkipped）依然合法', async () => {
    const { storageCleanupResponseDataSchema, storageCleanupAllResponseDataSchema } =
      await import('../../../../routes/admin-api/storage.routes.js');

    expect(
      storageCleanupResponseDataSchema.safeParse({
        cleanedUsers: 1,
        freedSpace: 100,
        details: [{ userId: 7, username: 'alice', freedSpace: 100 }],
      }).success
    ).toBe(true);
    expect(storageCleanupAllResponseDataSchema.safeParse({ deletedCount: 1, freedSpace: 100 }).success).toBe(true);
  });

  it('响应序列化：新字段经 Fastify response schema 后原样透传', async () => {
    mockAuth.behavior = 'pass';
    mockAdminStorage.getStorageStats.mockResolvedValue({
      users: [
        {
          ...oldShapeUser,
          machines: [{ machineId: 'machine-1', machineName: 'one', sessionsSize: 1, sharedSize: 2 }],
          sharedLastModified: 1_700_000_000_000,
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
      offlineMachines: 1,
    });
    mockAdminStorage.getSystemStorageStats.mockResolvedValue({
      totalUsers: 1,
      totalStorageSize: 100,
      uploadsSize: 0,
      screenshotsSize: 0,
      tempSize: 0,
      userStorageSize: 100,
      offlineMachines: 2,
    });

    const app = await buildApp();

    const statsRes = await app.inject({ method: 'GET', url: '/api/admin/storage/stats' });
    expect(statsRes.statusCode).toBe(200);
    const statsBody = statsRes.json();
    expect(statsBody.data.users[0].machines).toEqual([
      { machineId: 'machine-1', machineName: 'one', sessionsSize: 1, sharedSize: 2 },
    ]);
    expect(statsBody.data.users[0].sharedLastModified).toBe(1_700_000_000_000);
    expect(statsBody.data.offlineMachines).toBe(1);

    const systemRes = await app.inject({ method: 'GET', url: '/api/admin/storage/system-stats' });
    expect(systemRes.statusCode).toBe(200);
    expect(systemRes.json().data.offlineMachines).toBe(2);
  });

  it('响应序列化：服务没回新字段时（旧后端语义）响应里不出现，接口照常 200', async () => {
    mockAuth.behavior = 'pass';
    mockAdminStorage.getStorageStats.mockResolvedValue({
      users: [oldShapeUser],
      total: 1,
      page: 1,
      limit: 20,
    });

    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/admin/storage/stats' });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.users[0]).not.toHaveProperty('machines');
    expect(body.data).not.toHaveProperty('offlineMachines');
  });

  it('failedMachines 是可选字段：zod 校验通过、不在 required 数组里', async () => {
    const { storageStatsResponseDataSchema, storageSystemStatsResponseDataSchema } =
      await import('../../../../routes/admin-api/storage.routes.js');
    const { zodToJsonSchema } = await import('../../../../utils/json-schema.js');

    expect(
      storageStatsResponseDataSchema.safeParse({
        users: [oldShapeUser],
        total: 1,
        page: 1,
        limit: 20,
        offlineMachines: 0,
        failedMachines: 1,
      }).success
    ).toBe(true);
    expect(
      storageSystemStatsResponseDataSchema.safeParse({
        totalUsers: 1,
        totalStorageSize: 100,
        uploadsSize: 0,
        screenshotsSize: 0,
        tempSize: 0,
        userStorageSize: 100,
        failedMachines: 2,
      }).success
    ).toBe(true);

    // 旧代码上红的就是这两条：旧 schema 没有这个字段，生成的 JSON Schema 里没有它的 property
    const statsJson = zodToJsonSchema(storageStatsResponseDataSchema) as {
      properties: Record<string, unknown>;
      required?: string[];
    };
    expect(statsJson.properties.failedMachines).toBeDefined();
    expect(statsJson.required ?? []).not.toContain('failedMachines');

    const systemJson = zodToJsonSchema(storageSystemStatsResponseDataSchema) as {
      properties: Record<string, unknown>;
      required?: string[];
    };
    expect(systemJson.properties.failedMachines).toBeDefined();
    expect(systemJson.required ?? []).not.toContain('failedMachines');
  });

  it('响应序列化：一台在线机器没统计到 → 两个接口都带 failedMachines；服务不回时不出现', async () => {
    mockAuth.behavior = 'pass';
    mockAdminStorage.getStorageStats.mockResolvedValue({
      users: [oldShapeUser],
      total: 1,
      page: 1,
      limit: 20,
      offlineMachines: 0,
      failedMachines: 1,
    });
    mockAdminStorage.getSystemStorageStats.mockResolvedValue({
      totalUsers: 1,
      totalStorageSize: 100,
      uploadsSize: 0,
      screenshotsSize: 0,
      tempSize: 0,
      userStorageSize: 100,
      failedMachines: 1,
    });

    const app = await buildApp();

    // 旧代码上红的就是这两条：响应 schema 没有这个字段时 fastify 序列化会把它剥掉
    const statsRes = await app.inject({ method: 'GET', url: '/api/admin/storage/stats' });
    expect(statsRes.statusCode).toBe(200);
    expect(statsRes.json().data.failedMachines).toBe(1);

    const systemRes = await app.inject({ method: 'GET', url: '/api/admin/storage/system-stats' });
    expect(systemRes.statusCode).toBe(200);
    expect(systemRes.json().data.failedMachines).toBe(1);

    // 服务不回（没有统计失败的机器）→ 响应里不出现
    mockAdminStorage.getStorageStats.mockResolvedValue({ users: [oldShapeUser], total: 1, page: 1, limit: 20 });
    mockAdminStorage.getSystemStorageStats.mockResolvedValue({
      totalUsers: 1,
      totalStorageSize: 100,
      uploadsSize: 0,
      screenshotsSize: 0,
      tempSize: 0,
      userStorageSize: 100,
    });
    const appWithoutField = await buildApp();
    const statsRes2 = await appWithoutField.inject({ method: 'GET', url: '/api/admin/storage/stats' });
    expect(statsRes2.json().data).not.toHaveProperty('failedMachines');
    const systemRes2 = await appWithoutField.inject({ method: 'GET', url: '/api/admin/storage/system-stats' });
    expect(systemRes2.json().data).not.toHaveProperty('failedMachines');
  });
});
