import { FastifyInstance } from 'fastify';
import sessionController from '../controllers/session.controller.js';
import { zodToJsonSchema } from '../utils/json-schema.js';
import { zodToRequestSchema } from '../schemas/route-schema.js';
import {
  createSessionRequestInputSchema,
  createSessionResponseSchema,
  getSessionResponseSchema,
  getUserSessionsResponseSchema,
  releaseSessionResponseSchema,
  getAllSessionsResponseSchema,
  errorResponseSchema,
  sessionIdParamSchema,
  getSessionScreenshotResponseSchema,
  injectFileRequestSchema,
  uploadUrlRequestSchema,
  sessionListQueryInputSchema,
} from '../schemas/index.js';

export default async function sessionRoutes(fastify: FastifyInstance): Promise<void> {
  // 创建会话
  fastify.post(
    '/',
    {
      config: {
        rateLimit: { max: 20, timeWindow: '1 minute' },
      },
      onRequest: [fastify.verifyJWTOrApiKey],
      schema: {
        // 用不带 transform 的输入版：别名 args 归一到 browserArgs 是在 controller 的 parse 里做的
        body: zodToRequestSchema(createSessionRequestInputSchema),
        response: {
          201: zodToJsonSchema(createSessionResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['sessions'],
      },
    },
    sessionController.createSession
  );

  // 获取会话信息
  fastify.get(
    '/:id',
    {
      onRequest: [fastify.verifyJWTOrApiKey],
      schema: {
        params: zodToRequestSchema(sessionIdParamSchema),
        response: {
          200: zodToJsonSchema(getSessionResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['sessions'],
      },
    },
    sessionController.getSession
  );

  // 获取用户的所有会话
  fastify.get(
    '/',
    {
      onRequest: [fastify.verifyJWTOrApiKey],
      schema: {
        querystring: zodToRequestSchema(sessionListQueryInputSchema),
        response: {
          200: zodToJsonSchema(getUserSessionsResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['sessions'],
      },
    },
    sessionController.getUserSessions
  );

  // 释放会话
  fastify.post(
    '/:id/release',
    {
      onRequest: [fastify.verifyJWTOrApiKey],
      schema: {
        params: zodToRequestSchema(sessionIdParamSchema),
        response: {
          200: zodToJsonSchema(releaseSessionResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['sessions'],
      },
    },
    sessionController.releaseSession
  );

  // 关闭会话（管理员）
  fastify.post(
    '/:id/close',
    {
      onRequest: [fastify.verifyJWT, fastify.verifyAdmin],
      schema: {
        params: zodToRequestSchema(sessionIdParamSchema),
        response: {
          200: zodToJsonSchema(releaseSessionResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['sessions', 'admin'],
      },
    },
    sessionController.closeSession
  );

  // 获取所有会话（管理员）
  fastify.get(
    '/admin/all',
    {
      onRequest: [fastify.verifyJWT, fastify.verifyAdmin],
      schema: {
        querystring: zodToRequestSchema(sessionListQueryInputSchema),
        response: {
          200: zodToJsonSchema(getAllSessionsResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['sessions', 'admin'],
      },
    },
    sessionController.getAllSessions
  );

  // 获取会话截图
  fastify.get(
    '/:id/screenshot',
    {
      onRequest: [fastify.verifyJWTOrApiKey],
      schema: {
        params: zodToRequestSchema(sessionIdParamSchema),
        response: {
          200: zodToJsonSchema(getSessionScreenshotResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['sessions'],
      },
    },
    sessionController.getSessionScreenshot
  );

  // 注入文件到浏览器
  fastify.post(
    '/:id/inject-file',
    {
      onRequest: [fastify.verifyJWTOrApiKey],
      schema: {
        params: zodToRequestSchema(sessionIdParamSchema),
        body: zodToRequestSchema(injectFileRequestSchema),
        response: {
          200: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              data: { type: 'object' },
              message: { type: 'string' },
            },
          },
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['sessions'],
      },
    },
    sessionController.injectFileToSession
  );

  // URL 文件下载并注入浏览器
  fastify.post(
    '/:id/upload-url',
    {
      onRequest: [fastify.verifyJWTOrApiKey],
      schema: {
        params: zodToRequestSchema(sessionIdParamSchema),
        body: zodToRequestSchema(uploadUrlRequestSchema),
        response: {
          200: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              data: { type: 'object' },
              message: { type: 'string' },
            },
          },
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['sessions'],
      },
    },
    sessionController.uploadUrlToSession
  );
}
