import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { consoleSessionReleaseResponseSchema } from '../../schemas/console.schema.js';
import { errorResponseSchema, sessionIdParamSchema } from '../../schemas/common.schema.js';
import { sessionIdParamInputSchema } from '../../schemas/admin-api.schema.js';
import { releaseSession } from '../../controllers/console/sessions.controller.js';
import { createAuthenticate } from '../admin-api/authenticate.js';
import { sendError, sendSuccess } from '../../utils/response.js';
import { zodToJsonSchema } from '../../utils/json-schema.js';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';

const consoleSessionRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  const authenticate = createAuthenticate(fastify);

  // 单条结束会话（管理员）：路由层只把 releaseOne 的三种结果映射成 404 / 409 / 200，不写业务判断。
  // 409 的 error 是固定错误码 session_already_finished（不是文案），前端据此提示「会话已结束」并刷新。
  fastify.post(
    '/api/admin/sessions/:id/release',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(sessionIdParamInputSchema),
        response: {
          200: zodToJsonSchema(consoleSessionReleaseResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
          409: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['console', 'sessions'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      // 路由层只要求非空；uuid 格式在这里用 sessionIdParamSchema 卡（与 GET /api/admin/sessions/:id 同口径），
      // ZodError 由 tryCatchWrapper 统一回 400
      const { id: sessionId } = sessionIdParamSchema.parse(request.params);

      const result = await releaseSession(sessionId);

      if (result.outcome === 'not_found') {
        return sendError(reply, '会话不存在', 404);
      }
      if (result.outcome === 'already_finished') {
        return sendError(reply, 'session_already_finished', 409);
      }

      // status / end_time 取的是结束之后回读的值
      return sendSuccess(
        reply,
        {
          id: result.session.id,
          status: result.session.status,
          end_time: result.session.end_time,
        },
        '会话已结束'
      );
    })
  );
};

export default consoleSessionRoutes;
