import { FastifyInstance } from 'fastify';
import { zodToJsonSchema } from '../utils/json-schema.js';
import { zodToRequestSchema } from '../schemas/route-schema.js';
import authController from '../controllers/auth.controller.js';
import { getLoginRateLimitMax } from '../config/rate-limit.js';
import {
  loginRequestSchema,
  loginResponseSchema,
  currentUserResponseSchema,
  errorResponseSchema,
} from '../schemas/index.js';

export default async function authRoutes(fastify: FastifyInstance) {
  // 登录
  fastify.post(
    '/login',
    {
      config: {
        rateLimit: {
          max: getLoginRateLimitMax(),
          timeWindow: '1 minute',
        },
      },
      schema: {
        body: zodToRequestSchema(loginRequestSchema),
        response: {
          200: zodToJsonSchema(loginResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['auth'],
      },
    },
    authController.login
  );

  // 获取当前用户信息
  fastify.get(
    '/me',
    {
      onRequest: [fastify.verifyJWT],
      schema: {
        response: {
          200: zodToJsonSchema(currentUserResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['auth'],
        security: [{ bearerAuth: [] }],
      },
    },
    authController.getCurrentUser
  );

  // 验证 Token 有效性（支持 JWT Token 或 API Key，用于 SDK 集成测试）
  fastify.get(
    '/verify',
    {
      onRequest: [fastify.verifyJWTOrApiKey],
      schema: {
        response: {
          200: zodToJsonSchema(currentUserResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['auth'],
        security: [{ bearerAuth: [] }, { apiKey: [] }],
      },
    },
    authController.getCurrentUser
  );
}
