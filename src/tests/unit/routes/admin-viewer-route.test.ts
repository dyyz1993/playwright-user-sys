import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import adminAuthPageRoutes from '../../../routes/admin/auth.routes.js';
import { buildManager } from '../../../manager/app.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的跳转无关（写法同 x-frame-options.test.ts）
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

// 会话 id 是 uuid；格式不对的 id 不会进到 viewer 页面
const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';

describe('/viewer legacy route unification', () => {
  let app: ReturnType<typeof Fastify>;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    await app.register(adminAuthPageRoutes);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('redirects a session viewer to the unified browser-viewer', async () => {
    const response = await app.inject({ method: 'GET', url: `/viewer?sessionId=${SESSION_ID}` });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(`/browser-viewer/index.html?sessionId=${SESSION_ID}`);
  });

  it('preserves and encodes an optional viewer token', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/viewer?sessionId=${SESSION_ID}&token=abc/123`,
    });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(`/browser-viewer/index.html?sessionId=${SESSION_ID}&token=abc%2F123`);
  });

  // 旧 EJS 登录页已删（F-13）：回不去 /admin/login 就回新后台首页，未登录时前端守卫会带去登录页
  it('still redirects a missing session to the admin app root', async () => {
    const response = await app.inject({ method: 'GET', url: '/viewer' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/admin/');
  });

  it('redirects a malformed session id to the admin app root', async () => {
    const response = await app.inject({ method: 'GET', url: '/viewer?sessionId=session-123' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/admin/');
  });

  it('旧的页面登录 / 登出路由已删除（404）', async () => {
    const loginPage = await app.inject({ method: 'GET', url: '/admin/login' });
    expect(loginPage.statusCode).toBe(404);
    const loginPost = await app.inject({ method: 'POST', url: '/admin/login' });
    expect(loginPost.statusCode).toBe(404);
    const logout = await app.inject({ method: 'POST', url: '/admin/logout' });
    expect(logout.statusCode).toBe(404);
  });
});

/**
 * 上面那份用裸 Fastify 单独 register 路由文件，只能证明「文件里的行为对」，
 * 证明不了「真实应用真的注册了它」——F-13 就栽在这：文件留下了，注册行没搬进 routes/index.ts，
 * 单测全绿但线上 /viewer 是 404（POST /api/sessions 响应里的 viewerUrl 指向它）。
 * 这里用 buildManager() 走真实路由装配再 inject：文件没注册这条用例必红。
 */
describe('/viewer 在真实路由装配里（buildManager，防止文件在但没注册）', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildManager();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /viewer?sessionId=<uuid> → 302 到 browser-viewer（真实 routes 插件）', async () => {
    const response = await app.inject({ method: 'GET', url: `/viewer?sessionId=${SESSION_ID}` });
    expect(response.statusCode, '路由没注册时这里是 404').toBe(302);
    expect(response.headers.location).toBe(`/browser-viewer/index.html?sessionId=${SESSION_ID}`);
  });

  it('GET /viewer（缺 sessionId）→ 302 到 /admin/（真实 routes 插件）', async () => {
    const response = await app.inject({ method: 'GET', url: '/viewer' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/admin/');
  });

  it('GET /admin（不带斜杠）→ 308 到 /admin/，手敲地址能进新后台', async () => {
    const response = await app.inject({ method: 'GET', url: '/admin' });
    expect(response.statusCode, 'SPA 目录路由只认带斜杠的 /admin/，裸 /admin 要靠这条 308').toBe(308);
    expect(response.headers.location).toBe('/admin/');
  });
});
