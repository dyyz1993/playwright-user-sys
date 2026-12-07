import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import Fastify, { FastifyInstance, FastifyReply } from 'fastify';
import jwt from 'jsonwebtoken';
import authPlugin from '../../../plugins/auth.plugin.js';
import errorHandlerPlugin from '../../../plugins/error-handler.plugin.js';
import { ajvOptions } from '../../../plugins/ajv-options.js';
import cookie from '@fastify/cookie';
import adminRoutes from '../../../routes/admin.routes.js';
import { UserModel } from '../../../models/user.model.js';
import type { User } from '../../../models/user.model.js';
import { generateToken, getJwtSecret } from '../../../utils/auth.js';
import { UserRole, UserStatus } from '../../../shared/types/index.js';

/**
 * 旧管理后台各页面的角色校验：未登录、普通用户都进不了管理员页面，也拿不到页面数据。
 *
 * 和 admin-pages-validation.test.ts 的区别在认证钩子。那边把 verifyJWT 换成空函数，只测页面自己的入参校验；
 * 这里注册真实的 auth.plugin，「token → 按 id 找用户 → 以库里的角色为准」整条链都真的跑，只有「按 id 找用户」
 * 换成查一张内存表（写法同 health-metrics-auth.test.ts），不依赖数据库。路由走真实的 admin.routes.ts，
 * 页面取数的 controller 换成空实现：这里只关心「有没有放进去」，不关心页面长什么样。
 */

const pageData = vi.hoisted(() => ({
  getDashboardData: vi.fn(),
  getUsersPageData: vi.fn(),
  getUserEditPageData: vi.fn(),
  getSessionsPageData: vi.fn(),
  getSessionDetailPageData: vi.fn(),
  getMachinesPageData: vi.fn(),
  getMachineDetailPageData: vi.fn(),
  getLogsPageData: vi.fn(),
  getCreditsHistoryPageData: vi.fn(),
  getProfilePageData: vi.fn(),
}));

vi.mock('../../../controllers/admin/dashboard.controller.js', () => ({
  getDashboardData: pageData.getDashboardData,
  getEmptyDashboardData: vi.fn(() => ({})),
}));
vi.mock('../../../controllers/admin/users-page.controller.js', () => ({
  getUsersPageData: pageData.getUsersPageData,
}));
vi.mock('../../../controllers/admin/user-edit-page.controller.js', () => ({
  getUserEditPageData: pageData.getUserEditPageData,
}));
vi.mock('../../../controllers/admin/sessions-page.controller.js', () => ({
  getSessionsPageData: pageData.getSessionsPageData,
}));
vi.mock('../../../controllers/admin/session-detail-page.controller.js', () => ({
  getSessionDetailPageData: pageData.getSessionDetailPageData,
}));
vi.mock('../../../controllers/admin/machines-page.controller.js', () => ({
  getMachinesPageData: pageData.getMachinesPageData,
}));
vi.mock('../../../controllers/admin/machine-detail-page.controller.js', () => ({
  getMachineDetailPageData: pageData.getMachineDetailPageData,
}));
vi.mock('../../../controllers/admin/logs-page.controller.js', () => ({
  getLogsPageData: pageData.getLogsPageData,
}));
vi.mock('../../../controllers/admin/credits-page.controller.js', () => ({
  getCreditsHistoryPageData: pageData.getCreditsHistoryPageData,
}));
vi.mock('../../../controllers/admin/profile-page.controller.js', () => ({
  getProfilePageData: pageData.getProfilePageData,
}));
const mockWebLogin = vi.hoisted(() => vi.fn());
vi.mock('../../../services/auth.service.js', () => ({ webLogin: mockWebLogin }));

// ---------- 账号与 token ----------

const ADMIN_ID = 1;
const USER_ID = 2;
const DISABLED_ID = 3;
/** 库里不存在的 id：模拟「token 还没过期，账号已经被删」 */
const DELETED_ID = 999999;

function stubUser(id: number, username: string, role: UserRole, status: UserStatus = UserStatus.ACTIVE): User {
  return {
    id,
    username,
    password: 'not-a-real-password-hash',
    email: null,
    role,
    status,
    credits: 0,
    api_key: `api-key-of-${username}`,
    webhook_url: null,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

/** verifyJWT 的「按 id 找用户」查的就是这张表 */
const users: User[] = [
  stubUser(ADMIN_ID, 'root', UserRole.ADMIN),
  stubUser(USER_ID, 'bob', UserRole.USER),
  stubUser(DISABLED_ID, 'gone', UserRole.ADMIN, UserStatus.INACTIVE),
];

const adminToken = generateToken({ id: ADMIN_ID, username: 'root', role: UserRole.ADMIN });
const userToken = generateToken({ id: USER_ID, username: 'bob', role: UserRole.USER });
/** 库里是普通用户，token 里却写着 admin：角色以库里的为准 */
const forgedRoleToken = generateToken({ id: USER_ID, username: 'bob', role: UserRole.ADMIN });
/** 被停用的账号，即使角色是管理员也不能进 */
const disabledToken = generateToken({ id: DISABLED_ID, username: 'gone', role: UserRole.ADMIN });
const deletedUserToken = generateToken({ id: DELETED_ID, username: 'deleted', role: UserRole.ADMIN });
const expiredToken = jwt.sign({ id: USER_ID, username: 'bob', role: UserRole.USER }, getJwtSecret(), {
  expiresIn: -1,
});
const wrongSecretToken = jwt.sign(
  { id: USER_ID, username: 'bob', role: UserRole.USER },
  `${getJwtSecret()}-signed-with-another-key`,
  { expiresIn: '1h' }
);

const INVALID_TOKENS = [
  { name: '乱写的字符串', token: 'not.a.jwt' },
  { name: '过期的 token', token: expiredToken },
  { name: '用别的密钥签的 token', token: wrongSecretToken },
];

// ---------- 页面清单 ----------

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';
const MACHINE_ID = 'machine-01';

type PageDataLoader = keyof typeof pageData;

interface AdminPage {
  /** 用在用例标题里 */
  name: string;
  /** 路由里写的路径，用来和实际注册的路由对清单 */
  route: string;
  /** 实际请求的地址；带参数的路由填一个合法取值 */
  url: string;
  /** 已登录但不是管理员时 302 的去向 */
  deniedTo: string;
  /** 被拒时页面留下的提示 */
  deniedFlash?: string;
  /** 管理员访问时渲染的模板 */
  template: string;
  /** 管理员访问时页面去取数的函数；settings / files / storage 是纯静态页，没有 */
  loads?: PageDataLoader;
  /** loads 应该收到的参数 */
  loadsArgs?: unknown[];
  /** 管理员访问时传给页面的数据里必须包含的字段 */
  viewData?: Record<string, unknown>;
}

/** 只有管理员能看的页面。新增管理页要加到这里，下面每个用例都会自动跑一遍 */
const ADMIN_PAGES: AdminPage[] = [
  {
    name: '仪表盘',
    route: '/admin',
    url: '/admin',
    deniedTo: '/admin/login',
    deniedFlash: '需要管理员权限',
    template: 'pages/dashboard',
    loads: 'getDashboardData',
    loadsArgs: [ADMIN_ID],
  },
  {
    name: '用户管理',
    route: '/admin/users',
    url: '/admin/users',
    deniedTo: '/admin',
    template: 'pages/users',
    loads: 'getUsersPageData',
    loadsArgs: [{}],
  },
  {
    name: '编辑用户',
    route: '/admin/users/:id/edit',
    url: `/admin/users/${USER_ID}/edit`,
    deniedTo: '/admin',
    template: 'pages/user-edit',
    loads: 'getUserEditPageData',
    loadsArgs: [USER_ID],
  },
  {
    name: '会话管理',
    route: '/admin/sessions',
    url: '/admin/sessions',
    deniedTo: '/admin',
    template: 'pages/sessions',
    loads: 'getSessionsPageData',
    loadsArgs: [{}],
  },
  {
    name: '会话详情',
    route: '/admin/sessions/:id',
    url: `/admin/sessions/${SESSION_ID}`,
    deniedTo: '/admin',
    template: 'pages/session-detail',
    loads: 'getSessionDetailPageData',
    loadsArgs: [SESSION_ID],
  },
  {
    name: '机器管理',
    route: '/admin/machines',
    url: '/admin/machines',
    deniedTo: '/admin',
    template: 'pages/machines',
    loads: 'getMachinesPageData',
    loadsArgs: [{}],
  },
  {
    name: '机器详情',
    route: '/admin/machines/:id',
    url: `/admin/machines/${MACHINE_ID}`,
    deniedTo: '/admin',
    template: 'pages/machine-detail',
    loads: 'getMachineDetailPageData',
    loadsArgs: [MACHINE_ID],
  },
  {
    name: '操作日志',
    route: '/admin/logs',
    url: '/admin/logs',
    deniedTo: '/admin',
    template: 'pages/logs',
    loads: 'getLogsPageData',
    loadsArgs: [{}],
  },
  {
    name: '积分流水',
    route: '/admin/credits/history',
    url: '/admin/credits/history',
    deniedTo: '/admin',
    template: 'pages/credits-history',
    loads: 'getCreditsHistoryPageData',
    loadsArgs: [{}],
  },
  {
    name: '系统设置',
    route: '/admin/settings',
    url: '/admin/settings',
    deniedTo: '/admin',
    template: 'pages/settings',
  },
  {
    name: 'API Playground',
    route: '/admin/playground',
    url: '/admin/playground',
    deniedTo: '/admin',
    template: 'pages/api-playground',
    // 页面上展示的 API key 是登录管理员自己的
    viewData: { userApiKey: `api-key-of-root` },
  },
  {
    name: '文件上传',
    route: '/admin/files',
    url: '/admin/files',
    deniedTo: '/admin',
    template: 'pages/file-upload',
  },
  {
    name: '存储管理',
    route: '/admin/storage',
    url: '/admin/storage',
    deniedTo: '/admin',
    template: 'pages/storage',
  },
];

/** .each 的用例标题里要显示的两段文字放在前两项，页面本身放最后一项 */
const withTitle = (page: AdminPage): [string, string, AdminPage] => [page.route, page.name, page];

/** /admin 下不要求管理员的 GET 路由，逐个写明原因；新增这类路由要加进来，否则清单用例会红 */
const NOT_ADMIN_ONLY_ROUTES = [
  // 个人资料：谁登录就看谁的，取数只按登录者自己的 id
  '/admin/profile',
  // 登录前后台，本身就该公开
  '/admin/login',
  '/admin/logout',
  // 调试接口：只在非生产环境存在（生产环境一律 404），返回的都是调用者自己的请求和账号信息
  '/admin/debug/cookies',
  '/admin/debug/auth',
  '/admin/debug/user',
  '/admin/debug/profile-view',
];

// ---------- 测试应用 ----------

const flashes: Array<{ type: string; message: string }> = [];
const rendered: Array<{ template: string; data: Record<string, unknown> }> = [];
const registeredAdminRoutes = new Set<string>();

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  await app.register(errorHandlerPlugin);
  // 认证钩子是真的：未登录能不能进、token 里的角色算不算数，都由它决定
  await app.register(authPlugin);
  // verifyJWT 从 cookie 里读 token，与生产一样注册 cookie
  await app.register(cookie);
  // flash 在生产里由 @fastify/flash 提供；这里只记录 flash 的内容
  app.decorateRequest('flash', undefined as unknown as (..._args: never[]) => void);
  app.addHook('onRequest', async (request) => {
    request.flash = (type: string, message: string) => {
      flashes.push({ type, message });
    };
  });
  // 不渲染真实 EJS，只记录传进页面的模板和数据
  app.decorateReply('view', function (this: FastifyReply, template: string, data: Record<string, unknown>) {
    rendered.push({ template, data });
    return this.type('text/html').send('page');
  });
  // 记下实际注册了哪些 GET /admin 路由，用来核对页面清单没有漏
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (typeof route.url === 'string' && methods.includes('GET') && route.url.startsWith('/admin')) {
      registeredAdminRoutes.add(route.url);
    }
  });
  await app.register(adminRoutes);
  await app.ready();
  return app;
}

/** 浏览器地址栏请求：Accept 里声明要 HTML，token 在 cookie 里 */
const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
function browserHeaders(token?: string): Record<string, string> {
  return { accept: BROWSER_ACCEPT, ...(token ? { cookie: `token=${token}` } : {}) };
}
function tokenCookie(token: string): Record<string, string> {
  return { cookie: `token=${token}` };
}

describe('管理页的管理员校验', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    vi.spyOn(UserModel, 'findById').mockImplementation(async (id) => users.find((user) => user.id === id) ?? null);
    app = await buildApp();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    flashes.length = 0;
    rendered.length = 0;
    pageData.getDashboardData.mockResolvedValue({ stats: {} });
    pageData.getUsersPageData.mockResolvedValue({ users: [] });
    pageData.getUserEditPageData.mockResolvedValue({ userData: { username: 'bob' } });
    pageData.getSessionsPageData.mockResolvedValue({ sessions: [] });
    pageData.getSessionDetailPageData.mockResolvedValue({ session: { id: SESSION_ID } });
    pageData.getMachinesPageData.mockResolvedValue({ machines: [] });
    pageData.getMachineDetailPageData.mockResolvedValue({ machine: { name: MACHINE_ID } });
    pageData.getLogsPageData.mockResolvedValue({ logs: [] });
    pageData.getCreditsHistoryPageData.mockResolvedValue({ history: [] });
    pageData.getProfilePageData.mockResolvedValue({ userData: { username: 'bob' } });
  });

  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  /** 被拒的请求：不渲染页面，也不加载任何页面的数据 */
  function expectNothingLeaked(): void {
    expect(rendered).toHaveLength(0);
    for (const [name, loader] of Object.entries(pageData)) {
      expect(loader, `${name} 不应该被调用`).not.toHaveBeenCalled();
    }
  }

  describe.each(ADMIN_PAGES.map(withTitle))('GET %s（%s）', (_route, _name, page) => {
    it('未登录（浏览器请求）→ 302 到登录页，不加载页面数据', async () => {
      const res = await app.inject({ method: 'GET', url: page.url, headers: browserHeaders() });

      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/login');
      expectNothingLeaked();
    });

    it('未登录（不带 Accept 的请求）→ 401 JSON：说明路由上挂着 verifyJWT', async () => {
      // 页面自己的 requireAdmin 只会重定向；能回 401 的只有 verifyJWT
      const res = await app.inject({ method: 'GET', url: page.url });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ success: false, error: '未提供授权令牌' });
      expectNothingLeaked();
    });

    it(`已知坏样本：已登录但不是管理员 → 302 到 ${page.deniedTo}，不加载页面数据`, async () => {
      // 浏览器请求和接口式请求都一样
      for (const headers of [browserHeaders(userToken), tokenCookie(userToken)]) {
        flashes.length = 0;
        const res = await app.inject({ method: 'GET', url: page.url, headers });

        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe(page.deniedTo);
        expect(flashes.map((flash) => flash.message)).toEqual(page.deniedFlash ? [page.deniedFlash] : []);
      }
      expectNothingLeaked();
    });

    it('已知坏样本：token 放在 Authorization: Bearer 里、不是管理员 → 同样被拒', async () => {
      const res = await app.inject({
        method: 'GET',
        url: page.url,
        headers: { accept: BROWSER_ACCEPT, authorization: `Bearer ${userToken}` },
      });

      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(page.deniedTo);
      expectNothingLeaked();
    });

    it('已知坏样本：token 里写着 admin、库里的账号是普通用户 → 以库里的角色为准，同样被拒', async () => {
      const res = await app.inject({ method: 'GET', url: page.url, headers: browserHeaders(forgedRoleToken) });

      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(page.deniedTo);
      expectNothingLeaked();
    });

    it('管理员 → 200，页面带着管理员自己的身份正常渲染', async () => {
      const res = await app.inject({ method: 'GET', url: page.url, headers: browserHeaders(adminToken) });

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(rendered).toHaveLength(1);
      expect(rendered[0].template).toBe(page.template);
      expect(rendered[0].data.user).toEqual({ id: ADMIN_ID, username: 'root', role: 'admin' });
      expect(rendered[0].data).toMatchObject(page.viewData ?? {});
      if (page.loads) {
        const loader = pageData[page.loads];
        expect(loader).toHaveBeenCalledTimes(1);
        if (page.loadsArgs) {
          expect(loader).toHaveBeenCalledWith(...page.loadsArgs);
        }
      }
    });
  });

  describe('无效的登录态：每个管理页的处理一致', () => {
    const cases = ADMIN_PAGES.flatMap((page) =>
      INVALID_TOKENS.map((bad) => [page.route, bad.name, page.url, bad.token] as const)
    );

    it.each(cases)('GET %s，%s → 浏览器请求 302 到登录页，不带 Accept 时 401', async (_route, _name, url, token) => {
      const html = await app.inject({ method: 'GET', url, headers: browserHeaders(token) });
      expect(html.statusCode).toBe(302);
      expect(html.headers.location).toBe('/admin/login');

      const api = await app.inject({ method: 'GET', url, headers: tokenCookie(token) });
      expect(api.statusCode).toBe(401);
      expect(api.json()).toEqual({ success: false, error: '无效的令牌' });

      expectNothingLeaked();
    });

    const urls = ADMIN_PAGES.map((page) => [page.route, page.url] as const);

    it.each(urls)(
      'GET %s：被停用的账号（即使是管理员）→ 浏览器请求 302 到登录页，不带 Accept 时 403',
      async (_route, url) => {
        const html = await app.inject({ method: 'GET', url, headers: browserHeaders(disabledToken) });
        expect(html.statusCode).toBe(302);
        expect(html.headers.location).toBe('/admin/login');

        const api = await app.inject({ method: 'GET', url, headers: tokenCookie(disabledToken) });
        expect(api.statusCode).toBe(403);
        expect(api.json()).toEqual({ success: false, error: '用户已被禁用或暂停' });

        expectNothingLeaked();
      }
    );

    it.each(urls)(
      'GET %s：账号已被删除，token 还没过期 → 浏览器请求 302 到登录页，不带 Accept 时 401',
      async (_route, url) => {
        const html = await app.inject({ method: 'GET', url, headers: browserHeaders(deletedUserToken) });
        expect(html.statusCode).toBe(302);
        expect(html.headers.location).toBe('/admin/login');

        const api = await app.inject({ method: 'GET', url, headers: tokenCookie(deletedUserToken) });
        expect(api.statusCode).toBe(401);
        expect(api.json()).toEqual({ success: false, error: '无效的用户' });

        expectNothingLeaked();
      }
    );
  });

  describe('GET /admin/profile（个人资料：谁登录就看谁的，不要求管理员）', () => {
    it('未登录 → 浏览器请求 302 到登录页，不带 Accept 时 401', async () => {
      const html = await app.inject({ method: 'GET', url: '/admin/profile', headers: browserHeaders() });
      expect(html.statusCode).toBe(302);
      expect(html.headers.location).toBe('/admin/login');

      const api = await app.inject({ method: 'GET', url: '/admin/profile' });
      expect(api.statusCode).toBe(401);
      expectNothingLeaked();
    });

    it('普通用户 → 200，只按自己的 id 取数据', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/profile', headers: browserHeaders(userToken) });

      expect(res.statusCode).toBe(200);
      expect(rendered).toHaveLength(1);
      expect(rendered[0].template).toBe('pages/profile');
      expect(pageData.getProfilePageData).toHaveBeenCalledTimes(1);
      expect(pageData.getProfilePageData).toHaveBeenCalledWith(USER_ID);
    });

    it('管理员 → 200，同样只看自己的', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/profile', headers: browserHeaders(adminToken) });

      expect(res.statusCode).toBe(200);
      expect(rendered).toHaveLength(1);
      expect(pageData.getProfilePageData).toHaveBeenCalledTimes(1);
      expect(pageData.getProfilePageData).toHaveBeenCalledWith(ADMIN_ID);
    });

    it('已知坏样本：被停用的账号 → 浏览器请求 302 到登录页', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/profile', headers: browserHeaders(disabledToken) });

      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/admin/login');
      expectNothingLeaked();
    });
  });

  describe('页面清单', () => {
    it('和 admin.routes.ts 实际注册的 GET /admin 路由对得上：新增管理页必须进上面这张表', () => {
      const expected = [...ADMIN_PAGES.map((page) => page.route), ...NOT_ADMIN_ONLY_ROUTES].sort();

      expect([...registeredAdminRoutes].sort()).toEqual(expected);
    });
  });
});
