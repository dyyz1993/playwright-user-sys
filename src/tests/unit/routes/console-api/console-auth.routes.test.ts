import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../../manager/app.js';
import { generateToken } from '../../../../utils/auth.js';
import { UserModel } from '../../../../models/user.model.js';
import type { User } from '../../../../models/user.model.js';
import { UserRole, UserStatus } from '../../../../shared/types/index.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的登录会话无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

// 登录服务打桩：401 文案归一发生在控制器里，用可控的异常原文来验证它没有被改写
const authService = vi.hoisted(() => ({
  webLogin: vi.fn(),
  authenticateUser: vi.fn(),
}));
vi.mock('../../../../services/auth.service.js', () => authService);

/** 用户桩：字段满足 User 类型，verifyJWT 查库时回这个 */
function stubUser(role: UserRole, overrides: Partial<User> = {}): User {
  const isAdmin = role === UserRole.ADMIN;
  return {
    id: isAdmin ? 1 : 2,
    username: isAdmin ? 'root' : 'bob',
    password: 'not-a-real-password-hash',
    email: null,
    role,
    status: UserStatus.ACTIVE,
    credits: 0,
    api_key: null,
    webhook_url: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

function joinSetCookie(res: { headers: Record<string, unknown> }): string {
  const value = res.headers['set-cookie'];
  return Array.isArray(value) ? value.join('\n') : String(value);
}

describe('console-api 登录会话接口（POST / DELETE /api/auth/session）', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildManager();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // 切成生产环境再断言：getSafeErrorMessage 在生产对任何错误都回「服务器内部错误」，
    // 这时还能拿到「用户名或密码错误」/「账户已被禁用」，就说明路由没有把异常交给它兜底
    process.env.NODE_ENV = 'production';
  });

  afterEach(() => {
    process.env.NODE_ENV = 'test';
    vi.restoreAllMocks();
  });

  const LOGIN_USER = { id: 7, username: 'root', role: UserRole.ADMIN };

  /** 打桩一次成功登录：token 用真实的 generateToken 签出，后面 /me 要靠它过 verifyJWT */
  function mockSuccessfulLogin(): string {
    const token = generateToken(LOGIN_USER);
    authService.webLogin.mockResolvedValue({
      user: {
        ...LOGIN_USER,
        email: null,
        status: UserStatus.ACTIVE,
        credits: 0,
        api_key: null,
        webhook_url: null,
        created_at: new Date(),
      },
      token,
    });
    return token;
  }

  describe('POST /api/auth/session（登录并种 Cookie）', () => {
    it('登录成功：200，Set-Cookie 种 token（HttpOnly / SameSite=Lax / Path=/），data.user 只有 id、username、role', async () => {
      const token = mockSuccessfulLogin();

      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/session',
        payload: { username: 'root', password: 'correct-password' },
      });

      expect(res.statusCode).toBe(200);
      const setCookie = joinSetCookie(res);
      expect(setCookie).toContain('token=');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      expect(setCookie).toContain('Path=/');
      // inject 走 http：不该带 Secure（HTTPS 下才有）
      expect(setCookie).not.toContain('Secure');

      const body = res.json();
      expect(body.success).toBe(true);
      expect(body.data).toEqual({ user: { id: 7, username: 'root', role: 'admin' } });
      expect(Object.keys(body.data.user).sort()).toEqual(['id', 'role', 'username']);
      // 令牌只出现在 Cookie 里：响应体绝不带 JWT
      expect(body.data.user).not.toHaveProperty('token');
      expect(JSON.stringify(body)).not.toContain(token);
      expect(authService.webLogin).toHaveBeenCalledWith('root', 'correct-password', '127.0.0.1');
    });

    it('带上登录种下的 Cookie 请求 GET /api/auth/me 返回 200', async () => {
      const token = mockSuccessfulLogin();
      const findByIdSpy = vi
        .spyOn(UserModel, 'findById')
        .mockResolvedValue(stubUser(UserRole.ADMIN, { id: 7, username: 'root' }));

      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/session',
        payload: { username: 'root', password: 'correct-password' },
      });
      expect(login.statusCode).toBe(200);

      const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: `token=${token}` } });
      expect(me.statusCode).toBe(200);
      expect(me.json().success).toBe(true);
      expect(me.json().data.user.username).toBe('root');
      expect(me.json().data.user.id).toBe(7);
      findByIdSpy.mockRestore();
    });

    it('用户名或密码错误：401，error 写死「用户名或密码错误」', async () => {
      authService.webLogin.mockRejectedValue(new Error('用户名或密码错误'));

      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/session',
        payload: { username: 'root', password: 'wrong-password' },
      });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ success: false, error: '用户名或密码错误' });
    });

    it('账户被停用：401，error 写死「账户已被禁用」', async () => {
      authService.webLogin.mockRejectedValue(new Error('账户已被禁用'));

      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/session',
        payload: { username: 'root', password: 'correct-password' },
      });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ success: false, error: '账户已被禁用' });
    });

    it('登录服务的其他异常照常 500，不吞成 401', async () => {
      authService.webLogin.mockRejectedValue(new Error('登录以外的意外故障'));

      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/session',
        payload: { username: 'root', password: 'correct-password' },
      });

      expect(res.statusCode).toBe(500);
      expect(res.json().success).toBe(false);
    });

    it.each([
      [{ password: 'x' }, '缺 username'],
      [{ username: 'root' }, '缺 password'],
      [{ username: '', password: 'x' }, '空 username'],
      [{ username: 'u'.repeat(51), password: 'x' }, 'username 超过 50 字符'],
      [{ username: 'root', password: '' }, '空 password'],
      [{}, '空对象'],
    ])('入参不合法（%s）→ 400，且不调用登录服务', async (payload) => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/session', payload });
      expect(res.statusCode).toBe(400);
      const body = res.json();
      expect(body.success).toBe(false);
      expect(typeof body.error).toBe('string');
      expect(authService.webLogin).not.toHaveBeenCalled();
    });

    it('JSON 数字 username 被默认的 Ajv 钳制成字符串走登录流程：绝不能登录成功（与其他 JSON 登录路由同口径）', async () => {
      // 仓库默认 Ajv 带 coerceTypes：{ username: 1 } 进 handler 时已是 { username: '1' }，
      // 于是按「用户名或密码错误」处理。这里钉死的是安全不变量：类型混淆的入参绝不能登录成功
      authService.webLogin.mockRejectedValue(new Error('用户名或密码错误'));

      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/session',
        payload: { username: 1, password: 'x' },
      });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ success: false, error: '用户名或密码错误' });
      expect(joinSetCookie(res)).not.toContain('token=');
      expect(authService.webLogin).toHaveBeenCalledWith('1', 'x', '127.0.0.1');
    });
  });

  describe('DELETE /api/auth/session（登出）', () => {
    it('登出：200，Set-Cookie 清除 token，data 为 null', async () => {
      const res = await app.inject({ method: 'DELETE', url: '/api/auth/session' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true, data: null });
      const setCookie = joinSetCookie(res);
      expect(setCookie).toContain('token=');
      // 清除 Cookie 的标志：过期时间归零（Epoch）或 Max-Age=0
      expect(/Expires=Thu, 01 Jan 1970|Max-Age=0/.test(setCookie)).toBe(true);
    });

    it('登出之后 GET /api/auth/me 返回 401（Cookie 已被清除）', async () => {
      const token = mockSuccessfulLogin();
      const findByIdSpy = vi
        .spyOn(UserModel, 'findById')
        .mockResolvedValue(stubUser(UserRole.ADMIN, { id: 7, username: 'root' }));

      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/session',
        payload: { username: 'root', password: 'correct-password' },
      });
      expect(login.statusCode).toBe(200);

      const logout = await app.inject({ method: 'DELETE', url: '/api/auth/session' });
      expect(logout.statusCode).toBe(200);

      // 浏览器收到清除指令后不再携带 Cookie：用「无 Cookie」的请求模拟清除后的状态
      const me = await app.inject({ method: 'GET', url: '/api/auth/me' });
      expect(me.statusCode).toBe(401);
      expect(me.json().success).toBe(false);
      findByIdSpy.mockRestore();
    });
  });
});
