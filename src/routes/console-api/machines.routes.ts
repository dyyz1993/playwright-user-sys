import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  machineListResponseSchema,
  machineListQueryInputSchema,
  machineListQuerySchema,
} from '../../schemas/console.schema.js';
import { errorResponseSchema } from '../../schemas/common.schema.js';
import { getMachineList } from '../../controllers/console/machines.controller.js';
import { createAuthenticate } from '../admin-api/authenticate.js';
import { sendSuccess } from '../../utils/response.js';
import { zodToJsonSchema } from '../../utils/json-schema.js';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';

const consoleMachineRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  const authenticate = createAuthenticate(fastify);

  // 机器列表（管理员）：数量少不分页，按 hostname 升序；status 筛选作用于推导后的状态
  fastify.get(
    '/api/admin/machines',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(machineListQueryInputSchema),
        response: {
          200: zodToJsonSchema(machineListResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['console', 'machines'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      const query = machineListQuerySchema.parse(request.query);

      const result = await getMachineList({
        status: query.status || undefined,
        search: query.search,
      });

      return sendSuccess(reply, result);
    })
  );
};

export default consoleMachineRoutes;
