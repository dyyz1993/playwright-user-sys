import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import {
  createTestSessionsInputSchema,
  createTestSessionsBodySchema,
  createTestMachinesInputSchema,
  createTestMachinesBodySchema,
  seedBodySchema,
  seedDeleteQuerySchema,
} from '../../schemas/admin-api.schema.js';
import { createAuthenticate } from './authenticate.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';
import { sendSuccess } from '../../utils/response.js';
import * as AdminTestService from '../../services/admin-test.service.js';

export async function adminApiTestRoutes(fastify: FastifyInstance): Promise<void> {
  // 测试 / 造数接口只在端到端环境开放：生产模式默认不注册；只有显式设了
  // ENABLE_E2E_TEST_ROUTES=true（docker/docker-compose.e2e.yml）才在生产模式下注册。
  // 注册时读取环境变量，不要在 import 时定死——单测要先设好变量再建应用。
  const isProduction = process.env.NODE_ENV === 'production';
  const e2eSeedEnabled = process.env.ENABLE_E2E_TEST_ROUTES === 'true';
  if (isProduction && !e2eSeedEnabled) {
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

  fastify.post(
    '/api/admin/test/seed',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(seedBodySchema),
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const body = seedBodySchema.parse(request.body ?? {});

      // operation_logs.admin_id 是 NOT NULL：没传 admin_id 的日志行记到当前登录的管理员名下
      //（这个路由挂在 authenticate 后面，request.user 一定有值）
      const result = await AdminTestService.seed(body, request.user?.id);

      return sendSuccess(reply, result, '造数完成');
    })
  );

  fastify.delete(
    '/api/admin/test/seed',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(seedDeleteQuerySchema),
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const { prefix } = seedDeleteQuerySchema.parse(request.query ?? {});

      const deleted = await AdminTestService.clearSeeded(prefix);

      return sendSuccess(reply, deleted, '清理完成');
    })
  );
}
