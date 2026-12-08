import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { consoleConfigResponseSchema } from '../../schemas/console.schema.js';
import { getConsoleConfig } from '../../controllers/console/config.controller.js';
import { errorResponseSchema } from '../../schemas/common.schema.js';
import { sendSuccess } from '../../utils/response.js';
import { zodToJsonSchema } from '../../utils/json-schema.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';

const consoleConfigRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // 公开接口：不需要登录；内容只含端口与开关，可以短时间缓存
  fastify.get(
    '/api/config',
    {
      schema: {
        response: {
          200: zodToJsonSchema(consoleConfigResponseSchema),
          500: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['console'],
      },
    },
    tryCatchWrapper(async (_request, reply) => {
      reply.header('Cache-Control', 'public, max-age=60');
      return sendSuccess(reply, getConsoleConfig());
    })
  );
};

export default consoleConfigRoutes;
