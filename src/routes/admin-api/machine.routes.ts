import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { zodToJsonSchema } from '../../utils/json-schema.js';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import { z } from 'zod';
import { errorResponseSchema } from '../../schemas/index.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import {
  addMachineInputSchema,
  addMachineBodySchema,
  machineIdListInputSchema,
  batchRestartBodySchema,
} from '../../schemas/admin-machine.schema.js';
import { createAuthenticate } from './authenticate.js';
import * as AdminMachineService from '../../services/admin-machine.service.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';

export async function adminApiMachineRoutes(fastify: FastifyInstance): Promise<void> {
  const authenticate = createAuthenticate(fastify);

  fastify.post(
    '/api/admin/machines',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(addMachineInputSchema),
        response: {
          201: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              message: { type: 'string' },
              data: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  hostname: { type: 'string' },
                  ip: { type: 'string' },
                  grpcPort: { type: 'number' },
                  proxyPort: { type: 'number' },
                  maxInstances: { type: 'number' },
                  status: { type: 'string' },
                },
              },
            },
          },
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          409: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'machines'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const adminId = request.user?.id;
        // 主机名 / IP / 端口 / 实例数的格式和范围都在 schema 里，文案沿用接口原来的 400 文案
        const body = addMachineBodySchema.parse(request.body);

        const machine = await AdminMachineService.addMachine(body, adminId || 0);

        return reply.status(201).send({
          success: true,
          message: '机器添加成功',
          data: machine,
        });
      } catch (error: unknown) {
        if (error instanceof z.ZodError) {
          return reply.status(400).send({ success: false, error: formatZodIssues(error) });
        }
        request.log.error({ err: error }, '添加机器失败');
        const message = error instanceof Error ? error.message : '未知错误';
        if (message.includes('已存在')) {
          return reply.status(409).send({ success: false, error: message });
        }
        return reply.status(500).send({ success: false, error: '添加机器失败: ' + message });
      }
    }
  );

  fastify.post(
    '/api/admin/machines/batch-restart',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(machineIdListInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              message: z.string(),
              data: z.object({
                restarted: z.array(z.string()),
                failed: z.array(
                  z.object({
                    machineId: z.string(),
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
      const adminId = request.user?.id;
      const { machineIds } = batchRestartBodySchema.parse(request.body);

      const { restarted, failed } = await AdminMachineService.batchRestartMachines(machineIds, adminId || 0);

      return reply.send({
        success: true,
        message: `成功重启 ${restarted.length} 台机器${failed.length > 0 ? `，${failed.length} 台失败` : ''}`,
        data: { restarted, failed },
      });
    })
  );
}
