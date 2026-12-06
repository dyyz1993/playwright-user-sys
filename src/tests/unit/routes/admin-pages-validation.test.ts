import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance, FastifyReply } from 'fastify';
import { ajvOptions } from '../../../plugins/ajv-options.js';
import errorHandlerPlugin from '../../../plugins/error-handler.plugin.js';
import formbody from '@fastify/formbody';
import cookie from '@fastify/cookie';
import {
  adminLoginBodySchema,
  adminMachineIdParamSchema,
  adminSessionsPageQuerySchema,
  adminSessionIdParamSchema,
  adminUsersPageQuerySchema,
  viewerQuerySchema,
} from '../../../schemas/admin-pages.schema.js';

/**
 * 管理后台 EJS 页面：query / params / 登录 body 走 Zod。
 * 出错时保持页面原有的 flash + 重定向，不变成 JSON 400，更不能 500。
 */

const pageControllers = vi.hoisted(() => ({
  getUsersPageData: vi.fn(),
  getUserEditPageData: vi.fn(),
  getSessionsPageData: vi.fn(),
  getSessionDetailPageData: vi.fn(),
  getMachinesPageData: vi.fn(),
  getMachineDetailPageData: vi.fn(),
  getLogsPageData: vi.fn(),
  getCreditsHistoryPageData: vi.fn(),
}));

vi.mock('../../../controllers/admin/users-page.controller.js', () => ({
  getUsersPageData: pageControllers.getUsersPageData,
}));
vi.mock('../../../controllers/admin/user-edit-page.controller.js', () => ({
  getUserEditPageData: pageControllers.getUserEditPageData,
}));
vi.mock('../../../controllers/admin/sessions-page.controller.js', () => ({
  getSessionsPageData: pageControllers.getSessionsPageData,
}));
vi.mock('../../../controllers/admin/session-detail-page.controller.js', () => ({
  getSessionDetailPageData: pageControllers.getSessionDetailPageData,
}));
vi.mock('../../../controllers/admin/machines-page.controller.js', () => ({
  getMachinesPageData: pageControllers.getMachinesPageData,
}));
vi.mock('../../../controllers/admin/machine-detail-page.controller.js', () => ({
  getMachineDetailPageData: pageControllers.getMachineDetailPageData,
}));
vi.mock('../../../controllers/admin/logs-page.controller.js', () => ({
  getLogsPageData: pageControllers.getLogsPageData,
}));
vi.mock('../../../controllers/admin/credits-page.controller.js', () => ({
  getCreditsHistoryPageData: pageControllers.getCreditsHistoryPageData,
}));
const mockWebLogin = vi.hoisted(() => vi.fn());
vi.mock('../../../services/auth.service.js', () => ({ webLogin: mockWebLogin }));

const GOOD_UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const flashes: Array<{ type: string; message: string }> = [];
const rendered: Array<Record<string, unknown>> = [];
// 认证钩子不在被测范围内：直接当作已登录的用户。默认是管理员，用例可以切成普通用户
let currentRole = 'admin';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  await app.register(errorHandlerPlugin);
  // 登录表单是 application/x-www-form-urlencoded，与生产一样注册表单解析
  await app.register(formbody);
  // 登录成功要写 token cookie，与生产一样注册 cookie
  await app.register(cookie);
  app.decorate('verifyJWT', async () => {});
  app.decorateRequest('user', undefined as unknown as Record<string, unknown>);
  app.decorateRequest('flash', undefined as unknown as (..._args: never[]) => void);
  app.addHook('onRequest', async (request) => {
    request.user = { id: 1, role: currentRole, username: 'root' };
    request.flash = (type: string, message: string) => {
      flashes.push({ type, message });
    };
  });
  // 不渲染真实 EJS，只记录传进页面的数据
  app.decorateReply('view', function (this: FastifyReply, _template: string, data: Record<string, unknown>) {
    rendered.push(data);
    return this.type('text/html').send('page');
  });
  await app.register((await import('../../../routes/admin/auth.routes.js')).default);
  await app.register((await import('../../../routes/admin/user-pages.routes.js')).default);
  await app.register((await import('../../../routes/admin/session-pages.routes.js')).default);
  await app.register((await import('../../../routes/admin/machine-pages.routes.js')).default);
  await app.register((await import('../../../routes/admin/logs.routes.js')).default);
  await app.register((await import('../../../routes/admin/credits.routes.js')).default);
  await app.ready();
  return app;
}

describe('admin-pages.schema - schema 直测', () => {
  it('users：role / status / sort / order 只接受页面实际会发的取值', () => {
    expect(
      adminUsersPageQuerySchema.safeParse({ role: 'admin', status: 'active', sort: 'username', order: 'asc' }).success
    ).toBe(true);
    // page / limit 仍是字符串，夹紧留在 controller
    expect(adminUsersPageQuerySchema.parse({ page: 'abc', limit: '999' })).toEqual({ page: 'abc', limit: '999' });
    for (const bad of [
      { role: 'root' },
      { status: 'deleted' },
      { sort: 'id; drop table users' },
      { order: 'sideways' },
      { search: 'x'.repeat(201) },
      { page: 'x'.repeat(33) },
    ]) {
      expect(adminUsersPageQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('sessions：page / limit / userId 转成带边界的数字，不再出现 NaN', () => {
    expect(adminSessionsPageQuerySchema.parse({})).toEqual({});
    expect(adminSessionsPageQuerySchema.parse({ page: '0', limit: '999', userId: '5' })).toEqual({
      page: 1,
      limit: 100,
      userId: 5,
    });
    expect(adminSessionsPageQuerySchema.parse({ page: '-3', limit: '0' })).toEqual({ page: 1, limit: 1 });
    expect(adminSessionsPageQuerySchema.safeParse({ page: 'abc' }).success).toBe(false);
    for (const bad of [
      { page: 'abc' },
      { limit: '1.5' },
      { userId: 'abc' },
      { userId: '0' },
      { status: 'active; drop' },
      { sort: 'created_at; drop' },
      { order: 'up' },
      { dateRange: 'year' },
      { startDate: 'not-a-date' },
    ]) {
      expect(adminSessionsPageQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(
      adminSessionsPageQuerySchema.safeParse({
        status: 'ended',
        dateRange: 'week',
        startDate: '2026-12-01',
        endDate: '2026-12-05T23:59:59Z',
        sort: 'duration',
        order: 'desc',
      }).success
    ).toBe(true);
  });

  it('machine / session 的 params id', () => {
    expect(adminMachineIdParamSchema.safeParse({ id: 'machine-01_Ab' }).success).toBe(true);
    for (const bad of ['a/b', '../x', '', 'a'.repeat(65), '机器 1']) {
      expect(adminMachineIdParamSchema.safeParse({ id: bad }).success, bad).toBe(false);
    }
    expect(adminSessionIdParamSchema.safeParse({ id: GOOD_UUID }).success).toBe(true);
    expect(adminSessionIdParamSchema.safeParse({ id: 'abc' }).success).toBe(false);
  });

  it('登录 body：JSON 和表单进到 request.body 后结构一样', () => {
    expect(adminLoginBodySchema.parse({ username: 'root', password: 'secret' })).toEqual({
      username: 'root',
      password: 'secret',
    });
    for (const bad of [
      {},
      { username: 'root' },
      { username: '', password: 'x' },
      { username: 1, password: 'x' },
      null,
      '',
    ]) {
      expect(adminLoginBodySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(adminLoginBodySchema.safeParse({ username: 'u', password: 'p'.repeat(256) }).success).toBe(false);
  });

  it('viewer：sessionId 只接受 uuid', () => {
    expect(viewerQuerySchema.safeParse({}).success).toBe(true);
    expect(viewerQuerySchema.safeParse({ sessionId: GOOD_UUID }).success).toBe(true);
    expect(viewerQuerySchema.safeParse({ sessionId: 'abc' }).success).toBe(false);
  });
});

describe('admin 页面路由 - 路由级（app.inject）', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    currentRole = 'admin';
    flashes.length = 0;
    rendered.length = 0;
    pageControllers.getUsersPageData.mockResolvedValue({ users: [] });
    pageControllers.getUserEditPageData.mockResolvedValue({ userData: { username: 'bob' } });
    pageControllers.getSessionsPageData.mockResolvedValue({ sessions: [] });
    pageControllers.getSessionDetailPageData.mockResolvedValue({ session: { id: GOOD_UUID } });
    pageControllers.getMachinesPageData.mockResolvedValue({ machines: [] });
    pageControllers.getMachineDetailPageData.mockResolvedValue({ machine: { name: 'm1' } });
    pageControllers.getLogsPageData.mockResolvedValue({ logs: [] });
    pageControllers.getCreditsHistoryPageData.mockResolvedValue({ history: [] });
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET /admin/users', () => {
    it('已知坏样本：role 不是枚举值 → flash + 重定向，不是 500', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/users?role=root' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/users');
      expect(flashes[0].message).toContain('无效的角色');
      expect(pageControllers.getUsersPageData).not.toHaveBeenCalled();
    });

    it('已知坏样本：sort / order 乱填 → flash + 重定向', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/users?sort=id%3B%20drop&order=up' });
      expect(res.statusCode).toBe(302);
      expect(flashes[0].message).toContain('无效的排序字段');
    });

    it('合法 query → 200，controller 收到原样的字符串分页参数', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/users?page=abc&limit=999&role=admin&status=active' });
      expect(res.statusCode).toBe(200);
      expect(pageControllers.getUsersPageData).toHaveBeenCalledWith({
        page: 'abc',
        limit: '999',
        role: 'admin',
        status: 'active',
      });
    });

    it('已知坏样本：/admin/users/:id/edit 的 id 不是正整数 → flash 无效的用户 ID', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/users/abc/edit' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/users');
      expect(flashes[0].message).toBe('无效的用户 ID');
    });
  });

  describe('GET /admin/sessions', () => {
    it('已知坏样本：page=abc → 以前是 NaN 进 SQL，现在 flash + 重定向', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/sessions?page=abc' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/sessions');
      expect(flashes[0].message).toContain('页码格式无效');
      expect(pageControllers.getSessionsPageData).not.toHaveBeenCalled();
    });

    it('越界的 page / limit 夹紧：page=0&limit=999 → 1 / 100', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/sessions?page=0&limit=999&userId=5' });
      expect(res.statusCode).toBe(200);
      expect(pageControllers.getSessionsPageData).toHaveBeenCalledWith({ page: 1, limit: 100, userId: 5 });
    });

    it('已知坏样本：userId 不是数字 → flash + 重定向（以前是 NaN 进 SQL）', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/sessions?userId=abc' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/sessions');
      expect(flashes[0].message).toContain('无效的用户 ID');
    });

    it('已知坏样本：status / dateRange 不是枚举值 → flash + 重定向', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/sessions?status=active%3Bdrop&dateRange=year' });
      expect(res.statusCode).toBe(302);
      expect(flashes[0].message).toContain('无效的状态');
      expect(pageControllers.getSessionsPageData).not.toHaveBeenCalled();
    });

    it('已知坏样本：详情页 id 不是 uuid → flash 会话不存在 + 重定向', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/sessions/not-a-uuid' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/sessions');
      expect(flashes[0].message).toBe('会话不存在');
      expect(pageControllers.getSessionDetailPageData).not.toHaveBeenCalled();
    });
  });

  describe('GET /admin/machines', () => {
    it('已知坏样本：status 不是 online/offline → flash + 重定向', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/machines?status=booting' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/machines');
      expect(flashes[0].message).toContain('无效的状态');
    });

    it('已知坏样本：详情页 id 带斜杠 → flash 机器不存在 + 重定向', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/machines/a%2Fb' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/machines');
      expect(flashes[0].message).toBe('机器不存在');
    });

    it('合法 → 200', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/machines?status=online' });
      expect(res.statusCode).toBe(200);
      expect(pageControllers.getMachinesPageData).toHaveBeenCalledWith({ status: 'online' });
    });
  });

  describe('GET /admin/logs 与 /admin/credits/history', () => {
    it('已知坏样本：dateRange 不是枚举值 → flash + 重定向', async () => {
      const logs = await app.inject({ method: 'GET', url: '/admin/logs?dateRange=year' });
      expect(logs.statusCode).toBe(302);
      expect(logs.headers.location).toBe('/admin/logs');
      expect(flashes[0].message).toContain('无效的时间范围');

      const credits = await app.inject({ method: 'GET', url: '/admin/credits/history?dateRange=year' });
      expect(credits.statusCode).toBe(302);
      expect(credits.headers.location).toBe('/admin/credits/history');
    });

    it('合法 → 200，分页参数原样交给 controller 夹紧', async () => {
      const logs = await app.inject({ method: 'GET', url: '/admin/logs?page=abc&limit=0&action=登录&dateRange=all' });
      expect(logs.statusCode).toBe(200);
      expect(pageControllers.getLogsPageData).toHaveBeenCalledWith({
        page: 'abc',
        limit: '0',
        action: '登录',
        dateRange: 'all',
      });
      const credits = await app.inject({ method: 'GET', url: '/admin/credits/history?page=2' });
      expect(credits.statusCode).toBe(200);
      expect(pageControllers.getCreditsHistoryPageData).toHaveBeenCalledWith({ page: '2' });
    });
  });

  describe('GET /admin/credits/history 的管理员校验', () => {
    it('已知坏样本：已登录但不是管理员（role=user）→ 302 到 /admin，不查全员积分流水', async () => {
      currentRole = 'user';

      const res = await app.inject({ method: 'GET', url: '/admin/credits/history' });

      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin');
      expect(rendered).toHaveLength(0);
      expect(pageControllers.getCreditsHistoryPageData).not.toHaveBeenCalled();
    });

    it('管理员 → 200，积分流水交给 controller', async () => {
      currentRole = 'admin';

      const res = await app.inject({ method: 'GET', url: '/admin/credits/history?page=2' });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(pageControllers.getCreditsHistoryPageData).toHaveBeenCalledTimes(1);
      expect(pageControllers.getCreditsHistoryPageData).toHaveBeenCalledWith({ page: '2' });
    });
  });

  describe('POST /admin/login', () => {
    it('已知坏样本：空字段（JSON）→ flash 用户名和密码不能为空 + 重定向，不调登录', async () => {
      const res = await app.inject({ method: 'POST', url: '/admin/login', payload: { username: 'root' } });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/login');
      expect(flashes[0].message).toContain('用户名和密码不能为空');
      expect(mockWebLogin).not.toHaveBeenCalled();
    });

    it('已知坏样本：空请求体（表单）→ flash + 重定向，不是 500', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/admin/login',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: '',
      });
      expect(res.statusCode).toBe(302);
      expect(flashes[0].message).toContain('用户名和密码不能为空');
    });

    it('已知坏样本：字段类型不对（数字）→ flash + 重定向', async () => {
      const res = await app.inject({ method: 'POST', url: '/admin/login', payload: { username: 1, password: 2 } });
      expect(res.statusCode).toBe(302);
      expect(flashes[0].message).toContain('用户名和密码不能为空');
      expect(mockWebLogin).not.toHaveBeenCalled();
    });

    it('合法表单 → 调登录并跳到 /admin', async () => {
      mockWebLogin.mockResolvedValue({ user: { id: 1 }, token: 't' });
      const res = await app.inject({
        method: 'POST',
        url: '/admin/login',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'username=root&password=secret',
      });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin');
      expect(mockWebLogin).toHaveBeenCalledWith('root', 'secret', '127.0.0.1');
    });
  });

  describe('GET /viewer', () => {
    it('已知坏样本：sessionId 不是 uuid → 重定向到登录页（以前只判非空）', async () => {
      const res = await app.inject({ method: 'GET', url: '/viewer?sessionId=abc' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/login');
    });

    it('缺少 sessionId → 重定向到登录页（原行为）', async () => {
      const res = await app.inject({ method: 'GET', url: '/viewer' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/login');
    });
  });
});
