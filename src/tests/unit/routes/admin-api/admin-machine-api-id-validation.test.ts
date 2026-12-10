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

const mockGetMachineDetail = vi.hoisted(() => vi.fn());
const mockUpdateMachineConfig = vi.hoisted(() => vi.fn());
const mockHealthCheckMachine = vi.hoisted(() => vi.fn());
const mockBatchHealthCheck = vi.hoisted(() => vi.fn());

vi.mock('../../../../services/admin-machine.service.js', () => ({
  getMachineDetail: mockGetMachineDetail,
  updateMachineConfig: mockUpdateMachineConfig,
  healthCheckMachine: mockHealthCheckMachine,
  batchHealthCheck: mockBatchHealthCheck,
}));

function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  app.decorate('verifyJWT', async () => {});
  app.decorateRequest('user', undefined as unknown as Record<string, unknown>);
  app.register(errorHandlerPlugin);

  return import('../../../../routes/admin-machine-api.routes.js').then((mod) => {
    app.register(mod.default);
    return app.ready().then(() => app);
  });
}

const UUID_ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';

function detailFixture(id: string) {
  return {
    id,
    hostname: 'test',
    ip: '192.168.1.1',
    grpcPort: 50051,
    proxyPort: 8080,
    instanceCount: 0,
    maxInstances: 10,
    status: 'online',
    backendType: 'local' as const,
    schedulingTier: 'primary' as const,
    remoteProviders: null,
    lastSeen: null,
    activeSessions: 0,
    healthStatus: 'healthy' as const,
  };
}

describe('admin-machine-api routes - params.id 放开为字符串 ID', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockAuth.behavior = 'pass';
    mockGetMachineDetail.mockResolvedValue(null);
    mockUpdateMachineConfig.mockResolvedValue(detailFixture('1'));
    mockHealthCheckMachine.mockResolvedValue({
      machineId: '1',
      status: 'healthy',
      grpcConnected: true,
      checkedAt: new Date().toISOString(),
    });
    app = await buildApp();
  });

  it('GET /api/admin/machines/:id 接受字符串 ID（machine-1），查不到回 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/machines/machine-1' });
    expect(res.statusCode).toBe(404);
    expect(mockGetMachineDetail).toHaveBeenCalledWith('machine-1');
    const payload = res.json();
    expect(payload.success).toBe(false);
    expect(payload.error).toBe('机器不存在');
  });

  it('GET /api/admin/machines/:id 接受 UUID 形式的 ID', async () => {
    mockGetMachineDetail.mockResolvedValue(detailFixture(UUID_ID));

    const res = await app.inject({ method: 'GET', url: `/api/admin/machines/${UUID_ID}` });
    expect(res.statusCode).toBe(200);
    expect(mockGetMachineDetail).toHaveBeenCalledWith(UUID_ID);
    expect(res.json().data.id).toBe(UUID_ID);
  });

  it('GET /api/admin/machines/:id 接受纯数字 ID（原有行为保持）', async () => {
    mockGetMachineDetail.mockResolvedValue(detailFixture('1'));

    const res = await app.inject({ method: 'GET', url: '/api/admin/machines/1' });
    expect(res.statusCode).toBe(200);
    expect(mockGetMachineDetail).toHaveBeenCalledWith('1');
  });

  it('GET /api/admin/machines/:id 拒绝空格等非法字符（400，不查库）', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/machines/machine%201' });
    expect(res.statusCode).toBe(400);
    expect(mockGetMachineDetail).not.toHaveBeenCalled();
  });

  it('GET /api/admin/machines/:id 拒绝超过 64 位的 ID（400）', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/admin/machines/${'a'.repeat(65)}` });
    expect(res.statusCode).toBe(400);
    expect(mockGetMachineDetail).not.toHaveBeenCalled();
  });

  it('PUT /api/admin/machines/:id 接受字符串 ID（machine-1）', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/admin/machines/machine-1',
      payload: { hostname: 'test' },
    });
    expect(res.statusCode).toBe(200);
    expect(mockUpdateMachineConfig).toHaveBeenCalledWith('machine-1', { hostname: 'test' }, 1);
  });

  it('PUT /api/admin/machines/:id 仍然拒绝非法字符（空格 → 400）', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/admin/machines/machine%201',
      payload: { hostname: 'test' },
    });
    expect(res.statusCode).toBe(400);
    expect(mockUpdateMachineConfig).not.toHaveBeenCalled();
  });

  it('POST /api/admin/machines/:id/health-check 接受字符串 ID（machine-1）', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/admin/machines/machine-1/health-check' });
    expect(res.statusCode).toBe(200);
    expect(mockHealthCheckMachine).toHaveBeenCalledWith('machine-1');
  });

  it('POST /api/admin/machines/:id/health-check 仍然拒绝非法字符（空格 → 400）', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/admin/machines/machine%201/health-check' });
    expect(res.statusCode).toBe(400);
    expect(mockHealthCheckMachine).not.toHaveBeenCalled();
  });

  it('machineIdParamSchema 拒绝空串', async () => {
    const { machineIdParamSchema } = await import('../../../../schemas/index.js');
    const result = machineIdParamSchema.safeParse({ id: '' });
    expect(result.success).toBe(false);
  });
});

describe('admin-machine-api routes - auth enforcement', () => {
  it('GET /api/admin/machines/:id 未登录回 401', async () => {
    mockAuth.behavior = 'reject';
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/admin/machines/machine-1' });
    expect(res.statusCode).toBe(401);
  });
});
