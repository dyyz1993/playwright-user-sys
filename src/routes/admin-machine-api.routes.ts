import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { zodToJsonSchema } from '../utils/json-schema.js';
import { zodToRequestSchema } from '../schemas/route-schema.js';
import { z } from 'zod';
import { errorResponseSchema, machineIdParamSchema } from '../schemas/index.js';
import {
  updateMachineInputSchema,
  updateMachineBodySchema,
  machineIdListInputSchema,
  batchHealthCheckBodySchema,
} from '../schemas/admin-machine.schema.js';
import { createAuthenticate } from './admin-api/authenticate.js';
import * as AdminMachineService from '../services/admin-machine.service.js';
import { tryCatchWrapper } from '../utils/try-catch-wrapper.js';

export default async function adminMachineApiRoutes(fastify: FastifyInstance): Promise<void> {
  const authenticate = createAuthenticate(fastify);

  fastify.get(
    '/api/admin/machines/:id',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(machineIdParamSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                id: z.string(),
                hostname: z.string(),
                ip: z.string(),
                grpcPort: z.number().optional(),
                proxyPort: z.number().optional(),
                cpuUsage: z.number().optional(),
                memoryUsage: z.number().optional(),
                diskUsage: z.number().optional(),
                instanceCount: z.number(),
                maxInstances: z.number(),
                status: z.string(),
                // 机器类型与 provider 列表由机器端注册自报；档位管理员可改
                backendType: z.enum(['local', 'remote']),
                schedulingTier: z.enum(['primary', 'overflow', 'fallback']),
                remoteProviders: z
                  .array(
                    z.object({
                      name: z.string(),
                      kind: z.string(),
                      maxConcurrent: z.number(),
                    })
                  )
                  .nullable(),
                lastSeen: z.date(),
                activeSessions: z.number(),
                healthStatus: z.enum(['healthy', 'warning', 'offline', 'unknown']),
              }),
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'machines'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const { id: machineId } = machineIdParamSchema.parse(request.params);

      const machine = await AdminMachineService.getMachineDetail(machineId);

      if (!machine) {
        return reply.status(404).send({ success: false, error: '机器不存在' });
      }

      return reply.send({ success: true, data: machine });
    })
  );

  fastify.put(
    '/api/admin/machines/:id',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(machineIdParamSchema),
        body: zodToRequestSchema(updateMachineInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              message: z.string().optional(),
              data: z.object({
                id: z.string(),
                hostname: z.string(),
                ip: z.string(),
                grpcPort: z.number().optional(),
                proxyPort: z.number().optional(),
                maxInstances: z.number(),
                status: z.string(),
                // 档位更新后的回显；机器类型自报为准、不随更新变化，但更新接口的详情口径要一致
                backendType: z.enum(['local', 'remote']),
                schedulingTier: z.enum(['primary', 'overflow', 'fallback']),
                remoteProviders: z
                  .array(
                    z.object({
                      name: z.string(),
                      kind: z.string(),
                      maxConcurrent: z.number(),
                    })
                  )
                  .nullable(),
              }),
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'machines'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const adminId = request.user?.id;
        const { id: machineId } = machineIdParamSchema.parse(request.params);
        // 主机名 / IP / 端口 / 实例数的格式和范围都在 schema 里，文案沿用接口原来的 400 文案
        const body = updateMachineBodySchema.parse(request.body);

        const updatedMachine = await AdminMachineService.updateMachineConfig(machineId, body, adminId || 0);

        return reply.send({
          success: true,
          message: '机器配置已更新',
          data: updatedMachine,
        });
      } catch (error: unknown) {
        if (error instanceof z.ZodError) {
          const message = error.issues[0]?.message || '参数验证失败';
          return reply.status(400).send({ success: false, error: message });
        }
        request.log.error({ err: error }, '更新机器配置失败');
        const message = error instanceof Error ? error.message : '未知错误';
        if (message === '机器不存在') {
          return reply.status(404).send({ success: false, error: message });
        }
        return reply.status(500).send({ success: false, error: '更新机器配置失败: ' + message });
      }
    }
  );

  fastify.post(
    '/api/admin/machines/:id/health-check',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(machineIdParamSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                machineId: z.string(),
                status: z.enum(['healthy', 'unhealthy']),
                grpcConnected: z.boolean(),
                responseTime: z.number().optional(),
                activeInstances: z.number().optional(),
                systemInfo: z
                  .object({
                    cpuUsage: z.number(),
                    memoryUsage: z.number(),
                    diskUsage: z.number(),
                  })
                  .optional(),
                error: z.string().optional(),
                checkedAt: z.date(),
              }),
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'machines'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const { id: machineId } = machineIdParamSchema.parse(request.params);

      const result = await AdminMachineService.healthCheckMachine(machineId);

      return reply.send({ success: true, data: result });
    })
  );

  fastify.post(
    '/api/admin/machines/health-check/batch',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(machineIdListInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                total: z.number(),
                healthy: z.number(),
                unhealthy: z.number(),
                results: z.array(
                  z.object({
                    machineId: z.string(),
                    status: z.enum(['healthy', 'unhealthy']),
                    error: z.string().optional(),
                  })
                ),
              }),
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'machines'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const { machineIds } = batchHealthCheckBodySchema.parse(request.body);

      const results = await AdminMachineService.batchHealthCheck(machineIds);

      const healthy = results.filter((r) => r.status === 'healthy').length;
      const unhealthy = results.filter((r) => r.status === 'unhealthy').length;

      return reply.send({
        success: true,
        data: {
          total: results.length,
          healthy,
          unhealthy,
          results,
        },
      });
    })
  );
}
