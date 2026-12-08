import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../config/env.js';

/**
 * 管理后台前端（admin-ui 产物）的静态托管：静态文件 + 单页应用回退（任务 B-06）。
 *
 * 设计要点（01 第 12.2 节 / 07 第 5 节）：
 * - 前缀由 ADMIN_UI_BASE_PATH 决定，迁移期 /console/，切换（F-13）后 /admin/；
 * - 带内容哈希的 assets/* 永久缓存（immutable），index.html 永远重新验证（no-cache）；
 * - 只给新后台的 HTML 下发独立的 CSP，不影响查看器、Swagger 等依赖内联脚本的现有页面；
 * - 本插件作用域内的路由（静态资源与回退）不做全局限流：前端资源不占用每 IP 每分钟 100 次的接口额度；
 * - 产物不存在（本地开发走 Vite dev server、机器端进程等）时只打一条告警，服务照常启动。
 *
 * 【不要】用 fastify-plugin 包裹这个插件：那样它会在父作用域生效，onRoute 钩子
 * 会把后面注册的所有路由的限流都关掉。
 */
export interface AdminUiPluginOptions {
  /** 产物目录。默认按本文件位置推导（dist/plugins → 上两级，运行时是 /app/admin-ui）；测试注入临时目录用 */
  distDir?: string;
  /** 路由前缀。默认 env.ADMIN_UI_BASE_PATH（src/config/env.ts 登记）；测试注入用 */
  basePath?: string;
}

/** 只给新后台的 HTML 下发（01 第 11 节），不影响查看器、Swagger 等依赖内联脚本的现有页面 */
export const ADMIN_UI_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const adminUiPlugin: FastifyPluginAsync<AdminUiPluginOptions> = async (
  fastify: FastifyInstance,
  opts: AdminUiPluginOptions
) => {
  const basePath = opts.basePath ?? env.ADMIN_UI_BASE_PATH;
  // 与 src/plugins/index.ts 里 rootDir 的算法一致：dist/plugins → 上两级
  const distDir = opts.distDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'admin-ui');
  const indexPath = path.join(distDir, 'index.html');

  if (!fs.existsSync(indexPath)) {
    fastify.log.warn(`管理后台前端产物不存在，跳过托管：${indexPath}`);
    return;
  }

  // 只对这个作用域内的路由关闭全局限流（静态资源不该占用每 IP 每分钟 100 次的额度）
  fastify.addHook('onRoute', (routeOptions) => {
    routeOptions.config = { ...routeOptions.config, rateLimit: false };
  });

  await fastify.register(fastifyStatic, {
    root: distDir,
    prefix: basePath,
    decorateReply: false,
    cacheControl: false,
    wildcard: false,
    setHeaders(res, filePath) {
      // 带内容哈希的静态文件可以永久缓存；index.html 永远重新验证
      const immutable = filePath.includes(`${path.sep}assets${path.sep}`);
      res.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });

  // 单页应用回退：前端路由的路径都返回 index.html。
  // 入口页 GET /console/ 不用自己注册：@fastify/static 9 的 wildcard:false 会对含 index.html 的
  // 目录自己注册目录路由（GET /console/ 与 GET /console/index.html），再注册一条就是重复路由。
  const sendIndex = (_request: FastifyRequest, reply: FastifyReply) =>
    reply.type('text/html').header('Cache-Control', 'no-cache').send(fs.createReadStream(indexPath));

  fastify.get(`${basePath}*`, (request: FastifyRequest, reply: FastifyReply) => {
    const url = request.url.split('?')[0] ?? '';
    // 资源文件不存在就老实返回 404，不要把 HTML 当成 js/css 发出去
    if (url.startsWith(`${basePath}assets/`)) {
      return reply.code(404).type('text/plain').send('Not Found');
    }
    return sendIndex(request, reply);
  });

  fastify.addHook(
    'onSend',
    (
      _request: FastifyRequest,
      reply: FastifyReply,
      payload: unknown,
      done: (err: Error | null, payload: unknown) => void
    ) => {
      if (reply.getHeader('content-type')?.toString().includes('text/html')) {
        reply.header('Content-Security-Policy', ADMIN_UI_CSP);
      }
      done(null, payload);
    }
  );
};

export default adminUiPlugin;
