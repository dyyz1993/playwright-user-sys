import { FastifyInstance } from 'fastify';
import authRoutes from './auth.routes.js';
import userRoutes from './user.routes.js';
import sessionRoutes from './session.routes.js';
import machineRoutes from './machine.routes.js';
import adminApiRoutes from './admin-api/index.js';
import adminApiAuthRoutes from './admin-api-auth.routes.js';
import adminMachineApiRoutes from './admin-machine-api.routes.js';
import adminCloudApiRoutes from './admin-cloud-api.routes.js';
import consoleApiRoutes from './console-api/index.js';
import adminUiPlugin from '../plugins/admin-ui.plugin.js';
import fileRoutes from './file.routes.js';
import demoRoutes from './demo.routes.js';
import cdpRoutes from './cdp.routes.js';
import adminViewerRedirectRoutes from './admin/auth.routes.js';
import { createAuthenticate } from './admin-api/authenticate.js';

export default async function routes(fastify: FastifyInstance) {
  // 管理员接口的认证钩子（verifyJWT + 角色校验），与 admin-api 下的接口共用同一个
  const authenticate = createAuthenticate(fastify);

  // 注册所有路由
  fastify.register(authRoutes, { prefix: '/api/auth' });
  fastify.register(userRoutes, { prefix: '/api/users' });
  fastify.register(sessionRoutes, { prefix: '/api/sessions' });
  fastify.register(machineRoutes, { prefix: '/api/machines' });
  fastify.register(fileRoutes);

  // 旧后台唯一幸存的路由：/viewer 跳转（POST /api/sessions 响应里的 viewerUrl 指向它）。
  // 原来由 admin.routes.ts 无前缀注册，路径在根上；07 第 9 节：保留就单独注册。
  fastify.register(adminViewerRedirectRoutes);

  // 注册管理后台路由
  // 新后台前端静态产物：/admin/*（产物缺失时只打告警不托管，本地开发走 Vite dev server）
  fastify.register(adminUiPlugin);
  // 旧后台迁移期的 /console/* 前缀：308 永久重定向到 /admin/*，旧书签不失效（01 第 3.2 节）
  fastify.route({
    method: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH'],
    url: '/console/*',
    schema: { hide: true },
    handler: async (request, reply) => {
      const suffix = (request.raw.url ?? '/console/').slice('/console/'.length);
      return reply.redirect(`/admin/${suffix}`, 308);
    },
  });
  // 裸 /console（不带斜杠）不落在通配路由里，单独补一条
  fastify.route({
    method: ['GET', 'HEAD'],
    url: '/console',
    schema: { hide: true },
    handler: async (_request, reply) => reply.redirect('/admin/', 308),
  });
  // 同理补裸 /admin：SPA 目录路由只认带斜杠的 /admin/，不带斜杠手敲要能进后台。
  // 必须写死在这里而不是 admin-ui 插件里按 basePath 推导：basePath 配回 /console/ 时会与上面的 /console 兼容跳转撞成重复路由。
  fastify.route({
    method: ['GET', 'HEAD'],
    url: '/admin',
    schema: { hide: true },
    handler: async (_request, reply) => reply.redirect('/admin/', 308),
  });
  fastify.register(adminApiRoutes);
  fastify.register(adminApiAuthRoutes);
  fastify.register(adminMachineApiRoutes);
  // 云端浏览器的费用与审计接口（PR-2b）：总览 / 流水 / 价目 / 对账
  fastify.register(adminCloudApiRoutes);
  // 新后台（console）接口：迁移期与旧接口并行，共用同一套登录 Cookie
  fastify.register(consoleApiRoutes);
  fastify.register(demoRoutes);

  fastify.get('/remote-download.txt', async (_, reply) => {
    reply.header('content-type', 'text/plain');
    reply.header('content-disposition', 'attachment; filename="remote-download.txt"');
    return 'REMOTE-DOWNLOAD-PAYLOAD';
  });

  // CDP 兼容端点（无前缀，路径以 /json 开头）
  fastify.register(cdpRoutes);

  // 健康检查路由
  fastify.get('/health', async () => {
    const { getHealthStatus } = await import('../services/health.service.js');
    const { getSqliteClient } = await import('../config/db-driver.js');

    let wsConnectionCount = 0;
    try {
      const { getWsProxyService } = await import('@manager/app.js');
      const wsProxy = getWsProxyService();
      if (wsProxy) {
        wsConnectionCount = wsProxy.getActiveConnectionCount();
      }
    } catch {
      // manager app not available in machine service context
    }

    let grpcActiveConnections: () => string[] = () => [];
    let registeredMachineCount: () => Promise<number> = async () => 0;
    try {
      const { connectionManager } = await import('../services/machine-grpc/index.js');
      const { MachineModel } = await import('../models/machine.model.js');
      grpcActiveConnections = () => connectionManager.getActiveConnections();
      registeredMachineCount = () => MachineModel.countAll();
    } catch {
      // gRPC not available
    }

    return getHealthStatus({
      getActiveWsConnections: () => wsConnectionCount,
      getGrpcActiveConnections: grpcActiveConnections,
      getRegisteredMachineCount: registeredMachineCount,
      getSqliteClient,
    });
  });

  // Metrics 端点：报的是系统指标，只有管理员能读
  fastify.get('/api/health/metrics', { onRequest: [authenticate] }, async () => {
    const { getMetrics } = await import('../services/health.service.js');

    let wsConnectionCount = 0;
    try {
      const { getWsProxyService } = await import('@manager/app.js');
      const wsProxy = getWsProxyService();
      if (wsProxy) {
        wsConnectionCount = wsProxy.getActiveConnectionCount();
      }
    } catch {
      // manager app not available
    }

    return getMetrics({
      getActiveWsConnections: () => wsConnectionCount,
    });
  });

  // API 根路由
  fastify.get('/api', async () => {
    return {
      name: 'Playwright 用户管理系统 API',
      version: '1.0.0',
      docs: '/docs',
    };
  });

  // 根路由重定向到管理后台
  fastify.get('/', async (_, reply) => {
    return reply.redirect('/admin');
  });
}
