import { logger } from '@shared/utils/logger.js';
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { UserRole } from '@shared/types/index.js';
import { ZodError } from 'zod';
import { formatZodIssues } from '@shared/utils/validation.js';
import { zodToJsonSchema } from '../utils/json-schema.js';
import { zodToRequestSchema } from '../schemas/route-schema.js';
import {
  adminLoginRequestSchema,
  adminLoginResponseSchema,
  dashboardStatsResponseSchema,
  errorResponseSchema,
} from '../schemas/index.js';
import { authenticateUser } from '../services/auth.service.js';
import * as UserService from '../services/user.service.js';
import { sendSuccess, sendError, getSafeErrorMessage } from '../utils/response.js';
import { getLoginRateLimitMax } from '../config/rate-limit.js';
import { tryCatchWrapper } from '../utils/try-catch-wrapper.js';

export default async function adminApiAuthRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.post(
    '/api/admin/login',
    {
      config: {
        rateLimit: {
          max: getLoginRateLimitMax(),
          timeWindow: '1 minute',
        },
      },
      schema: {
        body: zodToRequestSchema(adminLoginRequestSchema),
        response: {
          200: zodToJsonSchema(adminLoginResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['auth'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { username, password } = adminLoginRequestSchema.parse(request.body);

        const result = await authenticateUser(username, password, request.ip);

        return sendSuccess(
          reply,
          {
            id: result.user.id,
            username: result.user.username,
            role: result.user.role,
            token: result.token,
          },
          '登录成功'
        );
      } catch (error: unknown) {
        // 这个 catch 原本把所有异常都当成"登录失败"回 401，请求体不合法要单独回 400
        if (error instanceof ZodError) {
          return sendError(reply, '无效的请求数据: ' + formatZodIssues(error), 400);
        }
        request.log.error({ err: error }, '登录失败');
        const msg = getSafeErrorMessage(error);
        return sendError(reply, msg, 401);
      }
    }
  );

  fastify.get(
    '/api/admin/dashboard/stats',
    {
      schema: {
        response: {
          200: zodToJsonSchema(dashboardStatsResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin'],
      },
      onRequest: [
        async (request, reply) => {
          try {
            await fastify.verifyJWT(request, reply);
            if (reply.sent) return;
            if (!request.user) {
              return sendError(reply, '未授权', 401);
            }
            if (request.user.role !== UserRole.ADMIN) {
              return sendError(reply, '需要管理员权限', 403);
            }
          } catch (error: unknown) {
            if (reply.sent) return;
            request.log.error({ err: error }, '认证失败');
            return sendError(reply, '认证失败', 401);
          }
        },
      ],
    },
    tryCatchWrapper(async (_request: FastifyRequest, reply: FastifyReply) => {
      const { memoryStore } = await import('../services/memory-store.service.js');

      const [usersData, newUsers, creditsData] = await Promise.all([
        UserService.getUserStats(),
        UserService.countNewUsers(7),
        UserService.getCreditsStats(),
      ]);
      const totalUsers = usersData.total || 0;
      const activeUsers = usersData.active || 0;

      // 保留无条件刷新一次，去掉此前在机器/会话为空时的冗余二次 loadInitialData 调用
      await memoryStore.loadInitialData();

      const updatedMachineStats = memoryStore.getMachineStats();
      const updatedSessionStats = memoryStore.getSessionStats();

      logger.info(
        `仪表盘统计: 在线机器 ${updatedMachineStats.online}/${updatedMachineStats.total}, 活跃会话 ${updatedSessionStats.active}/${updatedSessionStats.total}`
      );

      const totalCredits = creditsData.total || 0;
      const usedCredits = creditsData.used || 0;

      return sendSuccess(reply, {
        totalUsers,
        activeUsers,
        newUsers,
        totalMachines: updatedMachineStats.total,
        onlineMachines: updatedMachineStats.online,
        totalSessions: updatedSessionStats.total,
        activeSessions: updatedSessionStats.active,
        totalCredits,
        usedCredits,
      });
    })
  );
}
