import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { zodToJsonSchema } from '../../utils/json-schema.js';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import { z } from 'zod';
import {
  errorResponseSchema,
  idParamSchema,
  numericIdParamSchema,
  sessionIdParamSchema,
  timestampSchema,
} from '../../schemas/index.js';
import {
  sessionIdParamInputSchema,
  sessionIdsBodyInputSchema,
  batchReleaseBodySchema,
  refreshSessionStatusBodySchema,
  userSessionsQueryInputSchema,
  userSessionsQuerySchema,
  sessionListQueryInputSchema,
  sessionListQuerySchema,
  sessionStatsQueryInputSchema,
  sessionStatsQuerySchema,
} from '../../schemas/admin-api.schema.js';
import { sessionOptionsSchema } from '../../schemas/session.schema.js';
import { createAuthenticate } from './authenticate.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';
import * as AdminSessionService from '../../services/admin-session.service.js';

const sessionListItemAdminSchema = z.object({
  id: z.string(),
  user_id: z.number(),
  machine_id: z.string().nullable(),
  port: z.number().nullable(),
  status: z.string(),
  options: sessionOptionsSchema,
  start_time: timestampSchema,
  end_time: timestampSchema.nullable(),
  duration: z.number(),
  credits_used: z.number(),
  created_at: timestampSchema,
});

// 管理端的会话列表 / 详情：在会话本身的字段之外带 4 个关联字段，再加云端标识
// （backendType / remoteProvider 来自会话行的机器类型快照，attachRelationColumns 负责映射）。
// username 来自 LEFT JOIN，用户被删除后是 null；机器三列在没有机器（或机器记录已删）时是 null。
// 「某用户的会话」（/api/admin/users/:id/sessions）继续用 sessionListItemAdminSchema，响应保持现状。
const sessionListWithMachineAdminSchema = sessionListItemAdminSchema.extend({
  username: z.string().nullable(),
  machine_name: z.string().nullable(),
  machine_ip: z.string().nullable(),
  machine_proxy_port: z.number().nullable(), // machines.proxy_port 是整数列
  backendType: z.enum(['local', 'remote']),
  remoteProvider: z.string().nullable(),
});

const sessionDetailAdminSchema = sessionListWithMachineAdminSchema.extend({
  last_activity: timestampSchema.nullable(),
  error_message: z.string().nullable(),
  screenshot_url: z.string().nullable(),
  updated_at: timestampSchema,
});

export async function adminApiSessionRoutes(fastify: FastifyInstance): Promise<void> {
  const authenticate = createAuthenticate(fastify);

  fastify.post(
    '/api/admin/sessions/batch-release',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(sessionIdsBodyInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              message: z.string(),
              data: z.object({
                released: z.array(z.string()),
                failed: z.array(
                  z.object({
                    sessionId: z.string(),
                    error: z.string(),
                  })
                ),
              }),
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const { sessionIds } = batchReleaseBodySchema.parse(request.body);

      const { released, failed } = await AdminSessionService.batchReleaseSessions(sessionIds);

      return reply.send({
        success: true,
        message: `成功结束 ${released.length} 个会话${failed.length > 0 ? `，${failed.length} 个失败` : ''}`,
        data: { released, failed },
      });
    })
  );

  fastify.get(
    '/api/admin/users/:id/sessions',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        querystring: zodToRequestSchema(userSessionsQueryInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                items: z.array(sessionListItemAdminSchema),
                total: z.number(),
                page: z.number(),
                limit: z.number(),
                totalPages: z.number(),
              }),
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const { id: userId } = numericIdParamSchema.parse(request.params);
      const query = userSessionsQuerySchema.parse(request.query);

      const existingUser = await AdminSessionService.findUserById(userId);
      if (!existingUser) {
        return reply.status(404).send({ success: false, error: '用户不存在' });
      }

      const sessions = await AdminSessionService.getUserSessions(userId, {
        page: String(query.page),
        limit: String(query.limit),
      });

      return reply.send({
        success: true,
        data: sessions,
      });
    })
  );

  fastify.get(
    '/api/admin/sessions',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(sessionListQueryInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                items: z.array(sessionListWithMachineAdminSchema),
                total: z.number(),
                page: z.number(),
                limit: z.number(),
                totalPages: z.number(),
              }),
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'sessions'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const query = sessionListQuerySchema.parse(request.query);

      const result = await AdminSessionService.listSessions({
        page: String(query.page),
        limit: String(query.limit),
        sort: query.sort || 'created_at',
        order: query.order || 'desc',
        status: query.status,
        userId: query.userId === undefined ? undefined : String(query.userId),
        startDate: query.startDate,
        endDate: query.endDate,
        dateRange: query.dateRange,
        // schema 已 trim：全空格的 search 按不传处理
        search: query.search || undefined,
        machineId: query.machineId || undefined,
      });

      return reply.send({
        success: true,
        data: result,
      });
    })
  );

  fastify.get(
    '/api/admin/sessions/stats',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(sessionStatsQueryInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                total: z.number(),
                active: z.number(),
                ended: z.number(),
                error: z.number(),
                totalCreditsUsed: z.number(),
                totalDuration: z.number(),
                avgDuration: z.number(),
                byUser: z.array(
                  z.object({
                    user_id: z.number(),
                    username: z.string(),
                    sessionCount: z.number(),
                    creditsUsed: z.number(),
                  })
                ),
              }),
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'sessions'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const query = sessionStatsQuerySchema.parse(request.query);

      const stats = await AdminSessionService.getSessionStats(query);

      return reply.send({
        success: true,
        data: stats,
      });
    })
  );

  fastify.get(
    '/api/admin/sessions/:id',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(sessionIdParamInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: sessionDetailAdminSchema,
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'sessions'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const { id: sessionId } = sessionIdParamSchema.parse(request.params);

      const session = await AdminSessionService.getSessionDetail(sessionId);

      if (!session) {
        return reply.status(404).send({ success: false, error: '会话不存在' });
      }

      return reply.send({
        success: true,
        data: session,
      });
    })
  );

  fastify.post(
    '/api/admin/sessions/refresh-status',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(sessionIdsBodyInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                updated: z.number(),
                sessions: z.array(
                  z.object({
                    id: z.string(),
                    status: z.string(),
                  })
                ),
              }),
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'sessions'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const { sessionIds } = refreshSessionStatusBodySchema.parse(request.body);

      const sessions = await AdminSessionService.refreshSessionStatus(sessionIds);

      return reply.send({
        success: true,
        data: {
          updated: sessions.length,
          sessions,
        },
      });
    })
  );
}
