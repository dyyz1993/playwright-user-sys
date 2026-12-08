import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  creditHistoryQueryInputSchema,
  creditHistoryQuerySchema,
  creditHistoryResponseSchema,
  myCreditsQuerySchema,
  myCreditsResponseSchema,
  myStatsResponseSchema,
  myApiKeyResponseSchema,
} from '../../schemas/console.schema.js';
import { errorResponseSchema } from '../../schemas/common.schema.js';
import {
  getAdminCreditHistory,
  getMyCredits,
  getMyStats,
  getMyApiKey,
} from '../../controllers/console/credits.controller.js';
import { createAuthenticate } from '../admin-api/authenticate.js';
import { sendError, sendSuccess } from '../../utils/response.js';
import { zodToJsonSchema } from '../../utils/json-schema.js';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';

const consoleCreditsRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  const authenticate = createAuthenticate(fastify);

  // 管理员积分明细列表：按时间默认倒序，支持 userId / action / dateRange / startDate / endDate / order
  fastify.get(
    '/api/admin/credits/history',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(creditHistoryQueryInputSchema),
        response: {
          200: zodToJsonSchema(creditHistoryResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['console', 'admin'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      const query = creditHistoryQuerySchema.parse(request.query);
      const result = await getAdminCreditHistory(query);
      return sendSuccess(reply, result);
    })
  );

  // 当前登录用户的积分流水（个人资料页）
  fastify.get(
    '/api/users/me/credits',
    {
      onRequest: [fastify.verifyJWT],
      schema: {
        querystring: zodToRequestSchema(myCreditsQuerySchema),
        response: {
          200: zodToJsonSchema(myCreditsResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['console', 'users'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      const userId = request.user?.id;
      if (!userId) {
        return sendError(reply, '未授权', 401);
      }
      const { limit } = myCreditsQuerySchema.parse(request.query);
      const result = await getMyCredits(userId, limit);
      return sendSuccess(reply, result);
    })
  );

  // 当前登录用户的会话统计（个人资料页）
  fastify.get(
    '/api/users/me/stats',
    {
      onRequest: [fastify.verifyJWT],
      schema: {
        response: {
          200: zodToJsonSchema(myStatsResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['console', 'users'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      const userId = request.user?.id;
      if (!userId) {
        return sendError(reply, '未授权', 401);
      }
      const stats = await getMyStats(userId);
      return sendSuccess(reply, stats);
    })
  );

  // 按需取回当前登录用户自己的 API Key（个人资料页与 Playground 使用，不预取）
  fastify.get(
    '/api/users/me/api-key',
    {
      onRequest: [fastify.verifyJWT],
      schema: {
        response: {
          200: zodToJsonSchema(myApiKeyResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['console', 'users'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      const userId = request.user?.id;
      if (!userId) {
        return sendError(reply, '未授权', 401);
      }
      const data = await getMyApiKey(userId);
      if (!data) {
        return sendError(reply, '用户不存在', 404);
      }
      return sendSuccess(reply, data);
    })
  );
};

export default consoleCreditsRoutes;
