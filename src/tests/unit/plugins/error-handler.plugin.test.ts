import { describe, it, expect } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import { z, ZodError } from 'zod';
import errorHandlerPlugin from '../../../plugins/error-handler.plugin.js';

/**
 * 全局错误处理器的响应约定：
 * - handler 里 schema.parse() 抛出的 ZodError → 400（不是 500）
 * - Ajv 的路由校验错误 → 400，未知字段要把字段名带进文案
 * - 其它错误 → statusCode 或 500，且保持 success: false
 */
async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(errorHandlerPlugin);

  app.get('/zod-body', async () => {
    z.object({ name: z.string().min(3) }).parse({ name: 'x' });
    return { ok: true };
  });
  app.get('/zod-unknown', async () => {
    z.object({ name: z.string() }).strict().parse({ name: 'a', extra: 1 });
    return { ok: true };
  });
  app.get('/zod-raw-issue', async () => {
    throw new ZodError([{ code: 'custom', path: ['field', 'nested'], message: '自定义校验失败' }]);
  });
  app.get('/boom', async () => {
    throw new Error('数据库炸了');
  });
  app.get('/teapot', async (request, reply) => {
    reply.status(418);
    throw Object.assign(new Error('我是茶壶'), { statusCode: 418 });
  });

  await app.ready();
  return app;
}

describe('error-handler.plugin —— 校验错误一律 400', () => {
  it('handler 抛出的 ZodError → 400，文案沿用 "无效的请求数据: ..." 格式', async () => {
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/zod-body' });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      success: false,
      error: '无效的请求数据: String must contain at least 3 character(s)',
    });
  });

  it('Zod 的未知字段错误会把字段名列出来', async () => {
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/zod-unknown' });

    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe('无效的请求数据: 包含未知字段: extra');
  });

  it('自定义 issue 的文案原样带出', async () => {
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/zod-raw-issue' });

    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe('无效的请求数据: 自定义校验失败');
  });

  it('非校验错误保持原状态码语义：普通异常 500，带 statusCode 的按它来', async () => {
    const app = await buildApp();

    const boom = await app.inject({ method: 'GET', url: '/boom' });
    expect(boom.statusCode).toBe(500);
    expect(boom.json()).toEqual({ success: false, error: '数据库炸了' });

    const teapot = await app.inject({ method: 'GET', url: '/teapot' });
    expect(teapot.statusCode).toBe(418);
    expect(teapot.json()).toEqual({ success: false, error: '我是茶壶' });
  });

  it('生产环境下 5xx 不泄漏内部错误信息', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const app = await buildApp();
      const res = await app.inject({ method: 'GET', url: '/boom' });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ success: false, error: 'Internal Server Error' });
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previous;
      }
    }
  });
});
