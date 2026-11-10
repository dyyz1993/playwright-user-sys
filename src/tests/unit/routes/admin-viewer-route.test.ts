import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify from 'fastify';
import adminAuthPageRoutes from '../../../routes/admin/auth.routes.js';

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
    const response = await app.inject({ method: 'GET', url: '/viewer?sessionId=session-123' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/browser-viewer/index.html?sessionId=session-123');
  });

  it('preserves and encodes an optional viewer token', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/viewer?sessionId=session-123&token=abc/123',
    });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/browser-viewer/index.html?sessionId=session-123&token=abc%2F123');
  });

  it('still redirects a missing session to login', async () => {
    const response = await app.inject({ method: 'GET', url: '/viewer' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/admin/login');
  });
});
