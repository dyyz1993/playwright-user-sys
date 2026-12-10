import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify, { FastifyInstance, FastifyServerOptions } from 'fastify';
import { ajvOptions } from '../../../plugins/ajv-options.js';
import errorHandlerPlugin from '../../../plugins/error-handler.plugin.js';

/**
 * POST /api/sessions 的"严格模式"到底生不生效，取决于 Fastify 的 Ajv 配置：
 * 路由 schema 是 zodToJsonSchema(createSessionRequestSchema)，顶层 .strict() 会生成
 * additionalProperties: false；Fastify 默认的 removeAdditional: true 会把未知字段删掉再放行，
 * controller 里的 Zod 校验根本看不到它们（issue #66）。
 *
 * controller 用桩替换：这里只验证"路由层有没有把字段悄悄剥掉"，Zod 的内容校验见 schemas 测试。
 */
const mockCreateSession = vi.hoisted(() =>
  vi.fn(
    async (_request: { body: unknown }, reply: { code: (_status: number) => { send: (_body: unknown) => unknown } }) =>
      // 响应必须符合路由的 201 schema，否则会被响应序列化器拒掉变成 500
      reply.code(201).send({
        success: true,
        data: {
          id: 'session-1',
          status: 'created',
          created_at: new Date().toISOString(),
          browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x',
          directUrl: 'ws://127.0.0.1:8082/?sessionId=session-1',
          isCloud: false,
          cloudProvider: null,
        },
      })
  )
);

vi.mock('../../../controllers/session.controller.js', () => ({
  default: {
    createSession: mockCreateSession,
    getSession: vi.fn(),
    getUserSessions: vi.fn(),
    releaseSession: vi.fn(),
    getAllSessions: vi.fn(),
    closeSession: vi.fn(),
    getSessionScreenshot: vi.fn(),
    injectFileToSession: vi.fn(),
    uploadUrlToSession: vi.fn(),
  },
}));

async function buildApp(ajv: FastifyServerOptions['ajv']): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv });
  // 认证钩子不在被测范围内：全部放行
  for (const hook of ['verifyJWT', 'verifyAdmin', 'verifyApiKey', 'verifyJWTOrApiKey']) {
    app.decorate(hook, async () => {});
  }
  app.decorateRequest('user', undefined as unknown as Record<string, unknown>);
  await app.register(errorHandlerPlugin);
  const sessionRoutes = (await import('../../../routes/session.routes.js')).default;
  app.register(sessionRoutes, { prefix: '/api/sessions' });
  await app.ready();
  return app;
}

const validBody = { viewport: { width: 1280, height: 720 } };

describe('POST /api/sessions 未知字段的处理（issue #66）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('已知坏样本：Fastify 默认的 Ajv 配置会把未知字段悄悄删掉，请求照样 201', async () => {
    const app = await buildApp(undefined);
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { ...validBody, totallyBogusField: 1 },
    });

    expect(res.statusCode).toBe(201);
    // controller 收到的 body 里已经没有 totallyBogusField，它无从知道调用方传过这个字段
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ body: { viewport: { width: 1280, height: 720 } } }),
      expect.anything()
    );
  });

  it('使用 ajvOptions（生产配置）后，未知字段返回 400 并点名，controller 不会被调用', async () => {
    const app = await buildApp(ajvOptions);
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { ...validBody, totallyBogusField: 1 },
    });

    expect(res.statusCode).toBe(400);
    const body = res.json() as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(body.error).toBe('请求参数验证失败: 包含未知字段 totallyBogusField');
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('已废弃的 userDataDir 现在是未知字段：400，不会再被转发到 machine', async () => {
    const app = await buildApp(ajvOptions);
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { ...validBody, userDataDir: '/app' },
    });

    expect(res.statusCode).toBe(400);
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('proxyBypass / timezone / browserArgs 是合法字段：原样到达 controller，不会被剥掉', async () => {
    const app = await buildApp(ajvOptions);
    const payload = {
      ...validBody,
      proxyBypass: 'api.ipify.org',
      timezone: 'Asia/Shanghai',
      browserArgs: ['--site-per-process'],
    };
    const res = await app.inject({ method: 'POST', url: '/api/sessions', payload });

    expect(res.statusCode).toBe(201);
    expect(mockCreateSession).toHaveBeenCalledWith(expect.objectContaining({ body: payload }), expect.anything());
  });

  it('顶层 args（browserArgs 的别名）是合法字段：原样到达 controller，由它归一', async () => {
    // 已知坏样本：输入 schema 里不列 args 的话，严格模式下它就是未知字段，早就这么调用的调用方会开始收 400
    const app = await buildApp(ajvOptions);
    const payload = { ...validBody, args: ['--site-per-process'] };
    const res = await app.inject({ method: 'POST', url: '/api/sessions', payload });

    expect(res.statusCode).toBe(201);
    expect(mockCreateSession).toHaveBeenCalledWith(expect.objectContaining({ body: payload }), expect.anything());
  });

  it('嵌套对象保持宽松：storageState 的 cookie 带着 Puppeteer 导出的 priority 字段也能过路由层', async () => {
    const app = await buildApp(ajvOptions);
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: {
        ...validBody,
        storageState: {
          cookies: [
            {
              name: 'sid',
              value: 'abc',
              domain: '.example.com',
              path: '/',
              expires: -1,
              httpOnly: true,
              priority: 'Medium',
            },
          ],
        },
      },
    });

    expect(res.statusCode).toBe(201);
    expect(mockCreateSession).toHaveBeenCalled();
  });

  it('类型不对照样 400（viewport.width 必须是数字）', async () => {
    const app = await buildApp(ajvOptions);
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { viewport: { width: 'wide', height: 720 } },
    });

    expect(res.statusCode).toBe(400);
    expect(mockCreateSession).not.toHaveBeenCalled();
  });
});
