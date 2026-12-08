import fp from 'fastify-plugin';
import swagger from '@fastify/swagger';
import swaggerUI from '@fastify/swagger-ui';
import { FastifyInstance } from 'fastify';
import fastifyScalar from '@scalar/fastify-api-reference';
import scalarTheme from './scalar-theme.js';
import { env } from '../config/env.js';

export default fp(async function (fastify: FastifyInstance) {
  // 注册 Swagger 插件
  await fastify.register(swagger, {
    openapi: {
      info: {
        title: 'Playwright 用户管理系统 API',
        description: '用于管理 Playwright 实例的 API 文档',
        version: '1.0.0',
      },
      servers: [
        {
          url: `http://${env.HOST}:${env.PORT}`,
          description: 'HTTP Server',
        },
        {
          url: `https://${env.HOST}:${env.PORT}`,
          description: 'HTTPS Server',
        },
      ],
      // 与路由实际使用的 tags 对齐，另加 console 给新后台接口用（07 第 3 节）
      tags: [
        { name: 'auth', description: '认证与登录态' },
        { name: 'console', description: '管理后台专用接口' },
        { name: 'admin', description: '管理员接口' },
        { name: 'users', description: '用户接口（SDK / API Key）' },
        { name: 'sessions', description: '会话接口（SDK / API Key）' },
        { name: 'machines', description: '机器接口' },
        { name: 'storage', description: '存储管理接口' },
        { name: 'files', description: '文件接口' },
      ],
      components: {
        securitySchemes: {
          apiKey: {
            type: 'apiKey',
            name: 'x-api-key',
            in: 'header',
          },
          bearerAuth: {
            type: 'apiKey',
            name: 'Authorization',
            in: 'header',
          },
        },
      },
      security: [{ apiKey: [] }, { bearerAuth: [] }],
    },
  });

  // 注册 Swagger UI 插件
  await fastify.register(swaggerUI, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
    },
    staticCSP: true,
  });

  // 注册 Scalar API 参考插件
  await fastify.register(fastifyScalar, {
    routePrefix: '/reference',
    configuration: {
      customCss: scalarTheme,
    },
  });
});
