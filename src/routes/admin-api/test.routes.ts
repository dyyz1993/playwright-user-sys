import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import {
  createTestSessionsInputSchema,
  createTestSessionsBodySchema,
  createTestMachinesInputSchema,
  createTestMachinesBodySchema,
} from '../../schemas/admin-api.schema.js';
import { createAuthenticate } from './authenticate.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';
import * as AdminTestService from '../../services/admin-test.service.js';

export async function adminApiTestRoutes(fastify: FastifyInstance): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    return;
  }

  const authenticate = createAuthenticate(fastify);

  fastify.post(
    '/api/admin/test/sessions',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(createTestSessionsInputSchema),
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      // 这两个测试接口不传请求体也算合法（全部走缺省值）
      const { count, user_id: userId } = createTestSessionsBodySchema.parse(request.body ?? {});

      const sessions = await AdminTestService.createTestSessions(count, userId);

      return reply.send({
        success: true,
        message: `成功创建 ${sessions.length} 个测试会话`,
        data: { sessions },
      });
    })
  );

  fastify.post(
    '/api/admin/test/machines',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(createTestMachinesInputSchema),
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const { count } = createTestMachinesBodySchema.parse(request.body ?? {});

      const machines = await AdminTestService.createTestMachines(count);

      return reply.send({
        success: true,
        message: `成功创建 ${machines.length} 个测试机器`,
        data: { machines },
      });
    })
  );
}
