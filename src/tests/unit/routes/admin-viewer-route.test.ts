import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify from 'fastify';
import adminAuthPageRoutes from '../../../routes/admin/auth.routes.js';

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

  it('still redirects a missing session to login', async () => {
    const response = await app.inject({ method: 'GET', url: '/viewer' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/admin/login');
  });

  it('redirects a malformed session id to login', async () => {
    const response = await app.inject({ method: 'GET', url: '/viewer?sessionId=session-123' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/admin/login');
  });
});
