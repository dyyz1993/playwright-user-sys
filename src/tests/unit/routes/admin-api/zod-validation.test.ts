import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import errorHandlerPlugin from '../../../../plugins/error-handler.plugin.js';
// 与生产应用保持同一份 Ajv 配置，否则路由级校验行为和线上不一致
import { ajvOptions } from '../../../../plugins/ajv-options.js';
import * as UserService from '../../../../services/user.service.js';
import * as AdminMachineService from '../../../../services/admin-machine.service.js';
import * as AdminSessionService from '../../../../services/admin-session.service.js';
import * as AdminOpLogService from '../../../../services/admin-operation-log.service.js';
import * as AdminStorageService from '../../../../services/admin-storage.service.js';
import * as AdminTestService from '../../../../services/admin-test.service.js';
import * as AuthService from '../../../../services/auth.service.js';

vi.mock('../../../../routes/admin-api/authenticate.js', () => ({
  createAuthenticate: () => async (request: Record<string, unknown>) => {
    request.user = { id: 1, role: 'admin' };
  },
}));

vi.mock('../../../../services/user.service.js', () => ({
  createUser: vi.fn(),
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
  batchDeleteUsers: vi.fn(),
  addCredits: vi.fn(),
  batchRecharge: vi.fn(),
  resetApiKey: vi.fn(),
  listUsers: vi.fn(),
  getUserById: vi.fn(),
  getUserSessionStats: vi.fn(),
  exportUsersCsv: vi.fn(),
}));

vi.mock('../../../../services/auth.service.js', () => ({
  authenticateUser: vi.fn(),
}));

vi.mock('../../../../services/admin-machine.service.js', () => ({
  addMachine: vi.fn(),
  batchRestartMachines: vi.fn(),
  getMachineDetail: vi.fn(),
  updateMachineConfig: vi.fn(),
  healthCheckMachine: vi.fn(),
  batchHealthCheck: vi.fn(),
}));

vi.mock('../../../../services/admin-session.service.js', () => ({
  batchReleaseSessions: vi.fn(),
  findUserById: vi.fn(),
  getUserSessions: vi.fn(),
  listSessions: vi.fn(),
  getSessionStats: vi.fn(),
  getSessionDetail: vi.fn(),
  refreshSessionStatus: vi.fn(),
}));

vi.mock('../../../../services/admin-operation-log.service.js', () => ({
  getUserOperationLogs: vi.fn(),
  findUserById: vi.fn(),
  listOperationLogs: vi.fn(),
  getOperationLogStats: vi.fn(),
}));

vi.mock('../../../../services/admin-storage.service.js', () => ({
  getStorageStats: vi.fn(),
  cleanupUserData: vi.fn(),
  cleanupAllOldData: vi.fn(),
  getSystemStorageStats: vi.fn(),
}));

vi.mock('../../../../services/admin-test.service.js', () => ({
  createTestSessions: vi.fn(),
  createTestMachines: vi.fn(),
}));

type Body = { success?: boolean; error?: string; data?: Record<string, unknown>; message?: string };
type InjectResult = { statusCode: number; body: Body };

const UUID = '3f2b8c64-9d1e-4a7b-8c2d-0f1e2d3c4b5a';
const OVER_MAX_IDS = Array.from({ length: 101 }, (_, i) => i + 1);

async function inject(app: FastifyInstance, method: string, url: string, payload?: unknown): Promise<InjectResult> {
  const res = await app.inject({ method: method as 'GET', url, payload });
  let body: Body = {};
  if (res.headers['content-type']?.includes('application/json')) {
    body = res.json() as Body;
  }
  return { statusCode: res.statusCode, body };
}

// 说明：Fastify 默认的 Ajv 配置带 coerceTypes，布尔值 / 数字会被悄悄转成字符串（true → "true"，1 → "1"）。
// 所以"类型错误"的样本要用转不过去的值（'abc'、对象），否则在路由层就被 coerced 成合法值了
function expect400(result: InjectResult, messagePart?: string): void {
  expect(result.statusCode).toBe(400);
  expect(result.body.success).toBe(false);
  expect(typeof result.body.error).toBe('string');
  if (messagePart) {
    expect(result.body.error).toContain(messagePart);
  }
}

function mock<T extends (..._args: never[]) => unknown>(fn: T): Mock<T> {
  return fn as unknown as Mock<T>;
}

describe('管理后台 JSON API 的 Zod 校验（带生产同款 Ajv 配置 + 全局错误处理器）', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();

    mock(AuthService.authenticateUser).mockResolvedValue({
      user: { id: 1, username: 'admin', role: 'admin' },
      token: 'jwt-token',
    });
    mock(UserService.createUser).mockResolvedValue({
      id: 2,
      username: 'newuser',
      email: '',
      role: 'user',
      status: 'active',
      credits: 0,
      api_key: 'key',
    });
    mock(UserService.updateUser).mockResolvedValue({
      id: 1,
      username: 'u',
      email: 'u@test.com',
      role: 'user',
      status: 'active',
      credits: 1,
      webhook_url: null,
    });
    mock(UserService.addCredits).mockResolvedValue({ id: 1, username: 'u', credits: 200 });
    mock(UserService.batchDeleteUsers).mockResolvedValue({ deleted: [1, 2], failed: [] });
    mock(UserService.batchRecharge).mockResolvedValue({ recharged: [1], failed: [] });
    mock(UserService.exportUsersCsv).mockResolvedValue('ID,用户名\n1,u\n');
    mock(AdminMachineService.addMachine).mockResolvedValue({
      id: UUID,
      hostname: 'node-1',
      ip: '192.168.1.10',
      grpcPort: 50051,
      proxyPort: 8080,
      maxInstances: 10,
      status: 'offline',
    });
    mock(AdminMachineService.batchRestartMachines).mockResolvedValue({ restarted: ['m1'], failed: [] });
    mock(AdminMachineService.updateMachineConfig).mockResolvedValue({
      id: '1',
      hostname: 'node-1',
      ip: '192.168.1.10',
      grpcPort: 50051,
      proxyPort: 8080,
      maxInstances: 10,
      status: 'offline',
      backendType: 'local',
      schedulingTier: 'primary',
      remoteProviders: null,
    });
    mock(AdminMachineService.batchHealthCheck).mockResolvedValue([]);
    mock(AdminSessionService.batchReleaseSessions).mockResolvedValue({ released: [UUID], failed: [] });
    mock(AdminSessionService.findUserById).mockResolvedValue({ id: 1 });
    mock(AdminSessionService.getUserSessions).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 10,
      totalPages: 0,
    });
    mock(AdminSessionService.listSessions).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
      totalPages: 0,
    });
    mock(AdminSessionService.getSessionStats).mockResolvedValue({
      total: 0,
      active: 0,
      ended: 0,
      error: 0,
      totalCreditsUsed: 0,
      totalDuration: 0,
      avgDuration: 0,
      byUser: [],
    });
    mock(AdminSessionService.getSessionDetail).mockResolvedValue({
      id: UUID,
      user_id: 1,
      machine_id: null,
      port: null,
      status: 'ended',
      options: {},
      backendType: 'local',
      remoteProvider: null,
      start_time: new Date('2026-12-01T00:00:00Z'),
      end_time: null,
      duration: 10,
      credits_used: 1,
      created_at: new Date('2026-12-01T00:00:00Z'),
      username: 'u',
      machine_name: null,
      machine_ip: null,
      machine_proxy_port: null,
      last_activity: null,
      error_message: null,
      screenshot_url: null,
      updated_at: new Date('2026-12-01T00:00:00Z'),
    });
    mock(AdminSessionService.refreshSessionStatus).mockResolvedValue([{ id: UUID, status: 'ended' }]);
    mock(AdminOpLogService.getUserOperationLogs).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 10,
      totalPages: 0,
    });
    mock(AdminOpLogService.listOperationLogs).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
      totalPages: 0,
    });
    mock(AdminOpLogService.getOperationLogStats).mockResolvedValue({ total: 0, byAction: {} });
    mock(AdminStorageService.getStorageStats).mockResolvedValue({ users: [], total: 0, page: 1, limit: 20 });
    mock(AdminStorageService.cleanupUserData).mockResolvedValue({ cleanedUsers: 1, freedSpace: 0, details: [] });
    mock(AdminStorageService.cleanupAllOldData).mockResolvedValue({ deletedCount: 0, freedSpace: 0 });
    mock(AdminTestService.createTestSessions).mockResolvedValue([]);
    mock(AdminTestService.createTestMachines).mockResolvedValue([]);

    app = Fastify({ logger: false, ajv: ajvOptions });
    app.decorate('verifyJWT', async () => {});
    app.decorateRequest('user', undefined as unknown as Record<string, unknown>);
    app.register(errorHandlerPlugin);
    app.register((await import('../../../../routes/admin-api/index.js')).default);
    app.register((await import('../../../../routes/admin-machine-api.routes.js')).default);
    app.register((await import('../../../../routes/admin-api-auth.routes.js')).default);
    await app.ready();
  });

  // ---------- 登录 ----------

  describe('POST /api/admin/login', () => {
    it('缺密码 / 密码类型错误回 400，而不是被当成登录失败回 401', async () => {
      expect400(await inject(app, 'POST', '/api/admin/login', { username: 'admin' }));
      expect400(await inject(app, 'POST', '/api/admin/login', { username: 'admin', password: {} }), '请求参数验证失败');
      expect400(await inject(app, 'POST', '/api/admin/login', { username: '', password: 'x' }), '请求参数验证失败');
      expect(AuthService.authenticateUser).not.toHaveBeenCalled();
    });

    it('合法请求照常登录', async () => {
      const result = await inject(app, 'POST', '/api/admin/login', { username: 'admin', password: 'secret' });
      expect(result.statusCode).toBe(200);
      expect(result.body.data?.token).toBe('jwt-token');
    });
  });

  // ---------- 用户 ----------

  describe('用户管理', () => {
    it('POST /api/admin/users 缺必填字段 / 类型错误回 400', async () => {
      expect400(await inject(app, 'POST', '/api/admin/users', { username: 'newuser' }), '请求参数验证失败');
      expect400(await inject(app, 'POST', '/api/admin/users', { username: 'ab', password: 'Test1234' }));
      expect400(await inject(app, 'POST', '/api/admin/users', { username: 'newuser', password: {} }));
      expect(UserService.createUser).not.toHaveBeenCalled();
    });

    it('POST /api/admin/users 合法请求 201', async () => {
      const result = await inject(app, 'POST', '/api/admin/users', { username: 'newuser', password: 'Test1234' });
      expect(result.statusCode).toBe(201);
      expect(UserService.createUser).toHaveBeenCalledWith(
        { username: 'newuser', email: undefined, password: 'Test1234', role: undefined, credits: undefined },
        1
      );
    });

    it('PUT /api/admin/users/:id 非法邮箱 / 非法角色回 400', async () => {
      expect400(await inject(app, 'PUT', '/api/admin/users/1', { email: 'not-an-email' }));
      expect400(await inject(app, 'PUT', '/api/admin/users/1', { role: 'root' }));
      expect(UserService.updateUser).not.toHaveBeenCalled();
    });

    it('PUT /api/admin/users/:id 合法请求 200', async () => {
      const result = await inject(app, 'PUT', '/api/admin/users/1', { email: 'u@test.com', role: 'user' });
      expect(result.statusCode).toBe(200);
      expect(UserService.updateUser).toHaveBeenCalledWith(
        1,
        { email: 'u@test.com', role: 'user', status: undefined, webhook_url: undefined, password: undefined },
        1
      );
    });

    it('POST /api/admin/users/:id/credits 缺金额 / 类型错误 / 越界回 400', async () => {
      // 缺字段在路由层（Ajv required）就被拦下，文案是统一的"请求参数验证失败"
      expect400(await inject(app, 'POST', '/api/admin/users/1/credits', {}), '请求参数验证失败');
      expect400(await inject(app, 'POST', '/api/admin/users/1/credits', { amount: 'abc' }), '请求参数验证失败');
      expect400(await inject(app, 'POST', '/api/admin/users/1/credits', { amount: 0 }), '无效的点数金额');
      expect400(await inject(app, 'POST', '/api/admin/users/1/credits', { amount: -5 }), '无效的点数金额');
      expect400(await inject(app, 'POST', '/api/admin/users/1/credits', { amount: 1_000_001 }), '1,000,000');
      expect(UserService.addCredits).not.toHaveBeenCalled();
    });

    it('POST /api/admin/users/:id/credits 上限内的金额 200', async () => {
      const result = await inject(app, 'POST', '/api/admin/users/1/credits', { amount: 1_000_000, reason: '奖励' });
      expect(result.statusCode).toBe(200);
      expect(UserService.addCredits).toHaveBeenCalledWith(1, 1_000_000, 1, '奖励');
    });

    it('GET /api/admin/users/export 非法筛选值 400，空串表示不过滤', async () => {
      expect400(await inject(app, 'GET', '/api/admin/users/export?role=root'), '无效的角色筛选值');
      expect400(await inject(app, 'GET', '/api/admin/users/export?status=disabled'), '无效的状态筛选值');
      expect(UserService.exportUsersCsv).not.toHaveBeenCalled();

      const all = await inject(app, 'GET', '/api/admin/users/export?role=&status=&search=a');
      expect(all.statusCode).toBe(200);
      expect(UserService.exportUsersCsv).toHaveBeenLastCalledWith({ role: '', status: '', search: 'a' });
    });

    it('POST /api/admin/users/batch-delete 缺字段 / 空列表 / 非法 ID / 超上限回 400', async () => {
      expect400(await inject(app, 'POST', '/api/admin/users/batch-delete', {}), '请求参数验证失败');
      expect400(
        await inject(app, 'POST', '/api/admin/users/batch-delete', { userIds: [] }),
        '请提供要删除的用户 ID 列表'
      );
      expect400(await inject(app, 'POST', '/api/admin/users/batch-delete', { userIds: [0] }));
      expect400(await inject(app, 'POST', '/api/admin/users/batch-delete', { userIds: '1,2' }), '请求参数验证失败');
      expect400(await inject(app, 'POST', '/api/admin/users/batch-delete', { userIds: OVER_MAX_IDS }));
      expect(UserService.batchDeleteUsers).not.toHaveBeenCalled();
    });

    it('POST /api/admin/users/batch-delete 合法请求 200', async () => {
      const result = await inject(app, 'POST', '/api/admin/users/batch-delete', { userIds: [1, 2] });
      expect(result.statusCode).toBe(200);
      expect(UserService.batchDeleteUsers).toHaveBeenCalledWith([1, 2], 1);
    });

    it('POST /api/admin/users/batch-recharge 缺字段 / 金额越界 / 原因过长回 400', async () => {
      expect400(await inject(app, 'POST', '/api/admin/users/batch-recharge', { userIds: [1] }), '请求参数验证失败');
      expect400(
        await inject(app, 'POST', '/api/admin/users/batch-recharge', { userIds: [], credits: 10 }),
        '请提供要充值的用户 ID 列表'
      );
      expect400(
        await inject(app, 'POST', '/api/admin/users/batch-recharge', { userIds: [1], credits: 0 }),
        '无效的点数金额'
      );
      // 已知坏样本：以前 credits 没有上限，超大金额能直接入库
      expect400(
        await inject(app, 'POST', '/api/admin/users/batch-recharge', { userIds: [1], credits: 1_000_001 }),
        '1,000,000'
      );
      expect400(
        await inject(app, 'POST', '/api/admin/users/batch-recharge', {
          userIds: [1],
          credits: 10,
          reason: 'r'.repeat(501),
        }),
        '500'
      );
      expect(UserService.batchRecharge).not.toHaveBeenCalled();
    });

    it('POST /api/admin/users/batch-recharge 合法请求 200', async () => {
      const result = await inject(app, 'POST', '/api/admin/users/batch-recharge', {
        userIds: [1],
        credits: 1_000_000,
        reason: 'r'.repeat(500),
      });
      expect(result.statusCode).toBe(200);
      expect(UserService.batchRecharge).toHaveBeenCalledWith([1], 1_000_000, 1, 'r'.repeat(500));
    });
  });

  // ---------- 机器 ----------

  describe('机器管理', () => {
    it('POST /api/admin/machines 缺字段 / 非法 IP / 端口越界回 400', async () => {
      expect400(await inject(app, 'POST', '/api/admin/machines', { hostname: 'node-1' }), '请求参数验证失败');
      expect400(
        await inject(app, 'POST', '/api/admin/machines', { hostname: '', ip: '192.168.1.10' }),
        '主机名和IP地址不能为空'
      );
      expect400(
        await inject(app, 'POST', '/api/admin/machines', { hostname: 'node-1', ip: '300.1.1.1' }),
        '无效的IP地址格式'
      );
      expect400(
        await inject(app, 'POST', '/api/admin/machines', { hostname: 'node-1', ip: '192.168.1.10', grpcPort: 'x' })
      );
      expect400(
        await inject(app, 'POST', '/api/admin/machines', { hostname: 'node-1', ip: '192.168.1.10', grpcPort: 70000 }),
        'gRPC端口必须在1-65535之间'
      );
      expect400(
        await inject(app, 'POST', '/api/admin/machines', { hostname: 'node-1', ip: '192.168.1.10', proxyPort: 0 }),
        '代理端口必须在1-65535之间'
      );
      expect400(
        await inject(app, 'POST', '/api/admin/machines', { hostname: 'node-1', ip: '192.168.1.10', maxInstances: 0 })
      );
      expect(AdminMachineService.addMachine).not.toHaveBeenCalled();
    });

    it('POST /api/admin/machines 合法请求 201，maxInstances 缺省 10', async () => {
      const result = await inject(app, 'POST', '/api/admin/machines', { hostname: 'node-1', ip: '192.168.1.10' });
      expect(result.statusCode).toBe(201);
      expect(AdminMachineService.addMachine).toHaveBeenCalledWith(
        { hostname: 'node-1', ip: '192.168.1.10', maxInstances: 10 },
        1
      );
    });

    it('POST /api/admin/machines/batch-restart 缺字段 / 空列表 / 非法 ID 回 400', async () => {
      expect400(await inject(app, 'POST', '/api/admin/machines/batch-restart', {}), '请求参数验证失败');
      expect400(
        await inject(app, 'POST', '/api/admin/machines/batch-restart', { machineIds: [] }),
        '请提供要重启的机器 ID 列表'
      );
      expect400(await inject(app, 'POST', '/api/admin/machines/batch-restart', { machineIds: ['bad id;drop'] }));
      expect400(
        await inject(app, 'POST', '/api/admin/machines/batch-restart', { machineIds: [{}] }),
        '请求参数验证失败'
      );
      expect(AdminMachineService.batchRestartMachines).not.toHaveBeenCalled();
    });

    it('POST /api/admin/machines/batch-restart 合法请求 200', async () => {
      const result = await inject(app, 'POST', '/api/admin/machines/batch-restart', { machineIds: [UUID, 'nas-01'] });
      expect(result.statusCode).toBe(200);
      expect(AdminMachineService.batchRestartMachines).toHaveBeenCalledWith([UUID, 'nas-01'], 1);
    });

    it('PUT /api/admin/machines/:id 非法 IP / 端口越界回 400，文案沿用原来的写法', async () => {
      expect400(await inject(app, 'PUT', '/api/admin/machines/1', { ip: 'bad' }), '无效的 IP 地址格式');
      expect400(await inject(app, 'PUT', '/api/admin/machines/1', { grpcPort: 70000 }), 'gRPC 端口必须在 1-65535 之间');
      expect400(await inject(app, 'PUT', '/api/admin/machines/1', { proxyPort: 0 }), '代理端口必须在 1-65535 之间');
      expect400(await inject(app, 'PUT', '/api/admin/machines/1', { maxInstances: 1001 }), '1-1000');
      // 机器 ID 是字符串（B-04 起）：`abc` 是合法 ID，非法字符在路由层参数校验就被拦成 400（通用文案）
      expect400(await inject(app, 'PUT', '/api/admin/machines/bad%20id', { hostname: 'x' }));
      expect(AdminMachineService.updateMachineConfig).not.toHaveBeenCalled();
    });

    it('PUT /api/admin/machines/:id 合法请求 200', async () => {
      const ok = await inject(app, 'PUT', '/api/admin/machines/1', {
        hostname: 'node-2',
        ip: '10.1.1.1',
        grpcPort: 50051,
        proxyPort: 8080,
        maxInstances: 20,
      });
      expect(ok.statusCode).toBe(200);
      expect(AdminMachineService.updateMachineConfig).toHaveBeenLastCalledWith(
        '1',
        { hostname: 'node-2', ip: '10.1.1.1', grpcPort: 50051, proxyPort: 8080, maxInstances: 20 },
        1
      );
      const empty = await inject(app, 'PUT', '/api/admin/machines/1', {});
      expect(empty.statusCode).toBe(200);
      expect(AdminMachineService.updateMachineConfig).toHaveBeenLastCalledWith('1', {}, 1);
    });

    it('POST /api/admin/machines/health-check/batch 缺字段 / 空列表回 400', async () => {
      expect400(await inject(app, 'POST', '/api/admin/machines/health-check/batch', {}), '请求参数验证失败');
      expect400(
        await inject(app, 'POST', '/api/admin/machines/health-check/batch', { machineIds: [] }),
        '请提供要检查的机器 ID 列表'
      );
      expect(AdminMachineService.batchHealthCheck).not.toHaveBeenCalled();

      const ok = await inject(app, 'POST', '/api/admin/machines/health-check/batch', { machineIds: ['m1'] });
      expect(ok.statusCode).toBe(200);
      expect(AdminMachineService.batchHealthCheck).toHaveBeenCalledWith(['m1']);
    });
  });

  // ---------- 会话 ----------

  describe('会话管理', () => {
    it('POST /api/admin/sessions/batch-release 缺字段 / 空列表回 400', async () => {
      expect400(await inject(app, 'POST', '/api/admin/sessions/batch-release', {}), '请求参数验证失败');
      expect400(
        await inject(app, 'POST', '/api/admin/sessions/batch-release', { sessionIds: [] }),
        '请提供要结束的会话 ID 列表'
      );
      expect(AdminSessionService.batchReleaseSessions).not.toHaveBeenCalled();

      const ok = await inject(app, 'POST', '/api/admin/sessions/batch-release', { sessionIds: [UUID] });
      expect(ok.statusCode).toBe(200);
      expect(AdminSessionService.batchReleaseSessions).toHaveBeenCalledWith([UUID]);
    });

    it('POST /api/admin/sessions/refresh-status 的 sessionIds 改为必填且非空', async () => {
      // 已知坏样本：以前不传 sessionIds 也能过，服务端会刷新全库会话
      expect400(await inject(app, 'POST', '/api/admin/sessions/refresh-status', {}), '请求参数验证失败');
      expect400(
        await inject(app, 'POST', '/api/admin/sessions/refresh-status', { sessionIds: [] }),
        '请提供要刷新的会话 ID 列表'
      );
      expect(AdminSessionService.refreshSessionStatus).not.toHaveBeenCalled();

      const ok = await inject(app, 'POST', '/api/admin/sessions/refresh-status', { sessionIds: [UUID] });
      expect(ok.statusCode).toBe(200);
      expect(AdminSessionService.refreshSessionStatus).toHaveBeenCalledWith([UUID]);
    });

    it('GET /api/admin/users/:id/sessions 的 page/limit：类型错误 / 越界 400，缺省 1/10', async () => {
      expect400(await inject(app, 'GET', '/api/admin/users/1/sessions?page=abc'));
      expect400(await inject(app, 'GET', '/api/admin/users/1/sessions?page=1.5'));
      expect400(await inject(app, 'GET', '/api/admin/users/1/sessions?limit=0'));
      expect400(await inject(app, 'GET', '/api/admin/users/1/sessions?limit=501'));
      expect(AdminSessionService.getUserSessions).not.toHaveBeenCalled();

      const dflt = await inject(app, 'GET', '/api/admin/users/1/sessions');
      expect(dflt.statusCode).toBe(200);
      expect(AdminSessionService.getUserSessions).toHaveBeenLastCalledWith(1, { page: '1', limit: '10' });

      const ok = await inject(app, 'GET', '/api/admin/users/1/sessions?page=3&limit=50');
      expect(ok.statusCode).toBe(200);
      expect(AdminSessionService.getUserSessions).toHaveBeenLastCalledWith(1, { page: '3', limit: '50' });
    });

    it('GET /api/admin/sessions 列表的枚举 / 日期 / 分页非法回 400', async () => {
      expect400(await inject(app, 'GET', '/api/admin/sessions?dateRange=hack'), '无效的日期范围');
      expect400(await inject(app, 'GET', '/api/admin/sessions?status=running'), '无效的会话状态');
      expect400(await inject(app, 'GET', '/api/admin/sessions?sort=password'), '无效的排序字段');
      expect400(await inject(app, 'GET', '/api/admin/sessions?order=up'), '无效的排序方向');
      expect400(await inject(app, 'GET', '/api/admin/sessions?userId=abc'));
      expect400(await inject(app, 'GET', '/api/admin/sessions?userId=0'));
      // 已知坏样本：以前 new Date('banana') 得到 Invalid Date 也会拿去查库
      expect400(await inject(app, 'GET', '/api/admin/sessions?startDate=banana'), '日期格式无效');
      expect400(await inject(app, 'GET', '/api/admin/sessions?endDate=2026-13-45'), '日期格式无效');
      expect400(await inject(app, 'GET', '/api/admin/sessions?page=abc'));
      expect400(await inject(app, 'GET', '/api/admin/sessions?limit=0'));
      expect(AdminSessionService.listSessions).not.toHaveBeenCalled();
    });

    it('GET /api/admin/sessions 合法请求 200，参数原样传给服务', async () => {
      const dflt = await inject(app, 'GET', '/api/admin/sessions');
      expect(dflt.statusCode).toBe(200);
      expect(AdminSessionService.listSessions).toHaveBeenLastCalledWith({
        page: '1',
        limit: '20',
        sort: 'created_at',
        order: 'desc',
        status: undefined,
        userId: undefined,
        startDate: undefined,
        endDate: undefined,
        dateRange: undefined,
      });

      const ok = await inject(
        app,
        'GET',
        '/api/admin/sessions?page=2&limit=20&sort=duration&order=asc&status=error&userId=7&startDate=2026-12-01&endDate=2026-12-05T23:59:59%2B08:00&dateRange=yesterday'
      );
      expect(ok.statusCode).toBe(200);
      expect(AdminSessionService.listSessions).toHaveBeenLastCalledWith({
        page: '2',
        limit: '20',
        sort: 'duration',
        order: 'asc',
        status: 'error',
        userId: '7',
        startDate: '2026-12-01',
        endDate: '2026-12-05T23:59:59+08:00',
        dateRange: 'yesterday',
      });

      const all = await inject(app, 'GET', '/api/admin/sessions?sort=&order=&status=&userId=');
      expect(all.statusCode).toBe(200);
      expect(AdminSessionService.listSessions).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'created_at', order: 'desc', status: '', userId: undefined })
      );
    });

    it('GET /api/admin/sessions/stats 的 dateRange 非法回 400', async () => {
      expect400(await inject(app, 'GET', '/api/admin/sessions/stats?dateRange=year'), '无效的日期范围');
      expect400(await inject(app, 'GET', '/api/admin/sessions/stats?startDate=2026-02-30'), '日期格式无效');
      expect(AdminSessionService.getSessionStats).not.toHaveBeenCalled();

      const ok = await inject(app, 'GET', '/api/admin/sessions/stats?dateRange=today');
      expect(ok.statusCode).toBe(200);
      expect(AdminSessionService.getSessionStats).toHaveBeenCalledWith({ dateRange: 'today' });
    });

    it('GET /api/admin/sessions/:id 的 id 必须是 uuid', async () => {
      expect400(await inject(app, 'GET', '/api/admin/sessions/not-a-uuid'));
      expect(AdminSessionService.getSessionDetail).not.toHaveBeenCalled();

      const ok = await inject(app, 'GET', `/api/admin/sessions/${UUID}`);
      expect(ok.statusCode).toBe(200);
      expect(AdminSessionService.getSessionDetail).toHaveBeenCalledWith(UUID);
    });
  });

  // ---------- 操作日志 ----------

  describe('操作日志', () => {
    it('GET /api/admin/users/:id/logs 的 page/limit：类型错误 400，缺省 1/10', async () => {
      expect400(await inject(app, 'GET', '/api/admin/users/1/logs?page=abc'));
      expect400(await inject(app, 'GET', '/api/admin/users/1/logs?limit=0'));
      expect(AdminOpLogService.getUserOperationLogs).not.toHaveBeenCalled();

      const dflt = await inject(app, 'GET', '/api/admin/users/1/logs');
      expect(dflt.statusCode).toBe(200);
      expect(AdminOpLogService.getUserOperationLogs).toHaveBeenLastCalledWith(1, { page: '1', limit: '10' });

      const ok = await inject(app, 'GET', '/api/admin/users/1/logs?page=2&limit=5');
      expect(ok.statusCode).toBe(200);
      expect(AdminOpLogService.getUserOperationLogs).toHaveBeenLastCalledWith(1, { page: '2', limit: '5' });
    });

    it('GET /api/admin/operation-logs 的枚举 / 日期非法回 400', async () => {
      expect400(await inject(app, 'GET', '/api/admin/operation-logs?dateRange=foo'), '无效的日期范围');
      expect400(await inject(app, 'GET', '/api/admin/operation-logs?startDate=banana'), '日期格式无效');
      expect400(await inject(app, 'GET', '/api/admin/operation-logs?page=abc'));
      expect400(await inject(app, 'GET', '/api/admin/operation-logs?limit=x'));
      expect(AdminOpLogService.listOperationLogs).not.toHaveBeenCalled();
    });

    it('GET /api/admin/operation-logs 沿用夹紧规则，缺省 1/20', async () => {
      const dflt = await inject(app, 'GET', '/api/admin/operation-logs');
      expect(dflt.statusCode).toBe(200);
      expect(AdminOpLogService.listOperationLogs).toHaveBeenLastCalledWith(1, 20, {});

      const clamped = await inject(app, 'GET', '/api/admin/operation-logs?page=-3&limit=9999');
      expect(clamped.statusCode).toBe(200);
      expect(AdminOpLogService.listOperationLogs).toHaveBeenLastCalledWith(1, 100, {});
    });

    it('GET /api/admin/operation-logs/stats 的 dateRange 非法回 400，支持 yesterday 与起止日期', async () => {
      expect400(await inject(app, 'GET', '/api/admin/operation-logs/stats?dateRange=year'), '无效的日期范围');
      expect400(await inject(app, 'GET', '/api/admin/operation-logs/stats?startDate=banana'), '日期格式无效');
      expect(AdminOpLogService.getOperationLogStats).not.toHaveBeenCalled();

      const yesterday = await inject(app, 'GET', '/api/admin/operation-logs/stats?dateRange=yesterday');
      expect(yesterday.statusCode).toBe(200);
      expect(AdminOpLogService.getOperationLogStats).toHaveBeenLastCalledWith(
        expect.objectContaining({ startDate: expect.any(Date), endDate: expect.any(Date) })
      );

      const ok = await inject(app, 'GET', '/api/admin/operation-logs/stats?dateRange=month');
      expect(ok.statusCode).toBe(200);
      expect(AdminOpLogService.getOperationLogStats).toHaveBeenLastCalledWith(
        expect.objectContaining({ startDate: expect.any(Date) })
      );
    });
  });

  // ---------- 存储 ----------

  describe('存储管理', () => {
    it('GET /api/admin/storage/stats 的类型错误 / 枚举非法回 400，缺省 1/20', async () => {
      expect400(await inject(app, 'GET', '/api/admin/storage/stats?page=abc'));
      expect400(await inject(app, 'GET', '/api/admin/storage/stats?limit=0'));
      expect400(await inject(app, 'GET', '/api/admin/storage/stats?sortBy=email'), '无效的排序字段');
      expect400(await inject(app, 'GET', '/api/admin/storage/stats?sortOrder=up'), '无效的排序方向');
      expect400(await inject(app, 'GET', '/api/admin/storage/stats?userId=abc'));
      expect(AdminStorageService.getStorageStats).not.toHaveBeenCalled();

      const dflt = await inject(app, 'GET', '/api/admin/storage/stats');
      expect(dflt.statusCode).toBe(200);
      expect(AdminStorageService.getStorageStats).toHaveBeenLastCalledWith({ page: 1, limit: 20 });

      const ok = await inject(
        app,
        'GET',
        '/api/admin/storage/stats?userId=3&page=2&limit=50&sortBy=username&sortOrder=asc'
      );
      expect(ok.statusCode).toBe(200);
      expect(AdminStorageService.getStorageStats).toHaveBeenLastCalledWith({
        userId: 3,
        page: 2,
        limit: 50,
        sortBy: 'username',
        sortOrder: 'asc',
      });
    });

    it('POST /api/admin/storage/cleanup 缺字段 / 空列表 / 非法类型回 400', async () => {
      expect400(await inject(app, 'POST', '/api/admin/storage/cleanup', { userIds: [1] }), '请求参数验证失败');
      expect400(
        await inject(app, 'POST', '/api/admin/storage/cleanup', { userIds: [], type: 'all' }),
        '请提供要清理的用户 ID 列表'
      );
      expect400(
        await inject(app, 'POST', '/api/admin/storage/cleanup', { userIds: [1], type: 'invalid' }),
        '无效的清理类型'
      );
      expect400(await inject(app, 'POST', '/api/admin/storage/cleanup', { userIds: [-1], type: 'all' }));
      expect(AdminStorageService.cleanupUserData).not.toHaveBeenCalled();

      const ok = await inject(app, 'POST', '/api/admin/storage/cleanup', { userIds: [1, 2], type: 'shared' });
      expect(ok.statusCode).toBe(200);
      expect(AdminStorageService.cleanupUserData).toHaveBeenCalledWith([1, 2], 'shared', 1);
    });

    it('POST /api/admin/storage/cleanup-all 的 days 越界回 400，不传 days 照常成功', async () => {
      // 已知坏样本：以前 days 没有任何范围，传 -9999 能把所有数据都算成过期
      expect400(await inject(app, 'POST', '/api/admin/storage/cleanup-all', { days: 0 }));
      expect400(await inject(app, 'POST', '/api/admin/storage/cleanup-all', { days: -9999 }));
      expect400(await inject(app, 'POST', '/api/admin/storage/cleanup-all', { days: 3651 }), '1-3650');
      expect400(await inject(app, 'POST', '/api/admin/storage/cleanup-all', { days: 'abc' }), '请求参数验证失败');
      expect(AdminStorageService.cleanupAllOldData).not.toHaveBeenCalled();

      const noDays = await inject(app, 'POST', '/api/admin/storage/cleanup-all', {});
      expect(noDays.statusCode).toBe(200);
      expect(AdminStorageService.cleanupAllOldData).toHaveBeenLastCalledWith(undefined, 1);

      const ok = await inject(app, 'POST', '/api/admin/storage/cleanup-all', { days: 30 });
      expect(ok.statusCode).toBe(200);
      expect(AdminStorageService.cleanupAllOldData).toHaveBeenLastCalledWith(30, 1);
    });
  });

  // ---------- 测试数据 ----------

  describe('测试数据接口', () => {
    it('POST /api/admin/test/sessions 的 count 超上限 / 类型错误回 400', async () => {
      // 已知坏样本：以前 count 没有上限
      expect400(await inject(app, 'POST', '/api/admin/test/sessions', { count: 51 }));
      expect400(await inject(app, 'POST', '/api/admin/test/sessions', { count: 0 }));
      expect400(await inject(app, 'POST', '/api/admin/test/sessions', { count: Number.MAX_SAFE_INTEGER }));
      expect400(await inject(app, 'POST', '/api/admin/test/sessions', { count: 'abc' }));
      expect400(await inject(app, 'POST', '/api/admin/test/sessions', { user_id: 0 }));
      expect(AdminTestService.createTestSessions).not.toHaveBeenCalled();
    });

    it('POST /api/admin/test/sessions 缺省 count=1、user_id=1，上限内照常成功', async () => {
      const dflt = await inject(app, 'POST', '/api/admin/test/sessions', {});
      expect(dflt.statusCode).toBe(200);
      expect(AdminTestService.createTestSessions).toHaveBeenLastCalledWith(1, 1);

      const ok = await inject(app, 'POST', '/api/admin/test/sessions', { count: 50, user_id: 7 });
      expect(ok.statusCode).toBe(200);
      expect(AdminTestService.createTestSessions).toHaveBeenLastCalledWith(50, 7);
    });

    it('POST /api/admin/test/machines 的 count 超上限回 400，缺省 1', async () => {
      expect400(await inject(app, 'POST', '/api/admin/test/machines', { count: 51 }));
      expect400(await inject(app, 'POST', '/api/admin/test/machines', { count: 'abc' }));
      expect(AdminTestService.createTestMachines).not.toHaveBeenCalled();

      const ok = await inject(app, 'POST', '/api/admin/test/machines', { count: 50 });
      expect(ok.statusCode).toBe(200);
      expect(AdminTestService.createTestMachines).toHaveBeenCalledWith(50);
    });
  });
});
