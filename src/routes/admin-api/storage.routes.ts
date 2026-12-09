import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { zodToJsonSchema } from '../../utils/json-schema.js';
import { z } from 'zod';
import { errorResponseSchema } from '../../schemas/index.js';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import {
  storageStatsQueryInputSchema,
  storageStatsQuerySchema,
  storageCleanupInputSchema,
  storageCleanupBodySchema,
  storageCleanupAllInputSchema,
  storageCleanupAllBodySchema,
} from '../../schemas/admin-api.schema.js';
import { createAuthenticate } from './authenticate.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';
import * as AdminStorageService from '../../services/admin-storage.service.js';

/**
 * 存储接口的响应 schema（B-09 起：统计与清理向在线机器下发并汇总）。
 * 原有字段一个不动；新字段全部 .optional()——旧客户端拿不到新字段时行为不变。
 * 挂成常量导出是为了让契约测试能直接 import 断言（新字段必须 optional）。
 */

/** machines[]：该用户的数据分布在哪些机器上（各机器相加 = 这一行） */
export const storageStatsUserMachineSchema = z.object({
  machineId: z.string(),
  machineName: z.string(),
  sessionsSize: z.number(),
  sharedSize: z.number(),
});

export const storageStatsUserSchema = z.object({
  userId: z.number(),
  username: z.string(),
  sessionsSize: z.number(),
  sharedSize: z.number(),
  totalSize: z.number(),
  sessionsCount: z.number(),
  isOverLimit: z.boolean(),
  machines: z.array(storageStatsUserMachineSchema).optional(),
  /** 该用户所有共享目录里最新一个文件的修改时间（过期判定口径）；没有共享目录时为 null */
  sharedLastModified: z.number().nullable().optional(),
});

export const storageStatsResponseDataSchema = z.object({
  users: z.array(storageStatsUserSchema),
  total: z.number(),
  page: z.number(),
  limit: z.number(),
  /** 已登记但当前不在线、这次没统计到的机器数 */
  offlineMachines: z.number().optional(),
  /** 在线但这次没统计到的机器数（旧版机器端回 UNIMPLEMENTED 或响应超时） */
  failedMachines: z.number().optional(),
});

export const storageCleanupSkippedMachineSchema = z.object({
  machineId: z.string(),
  machineName: z.string(),
});

export const storageCleanupActiveSkippedSchema = z.object({
  userId: z.number(),
  username: z.string(),
});

export const storageCleanupResponseDataSchema = z.object({
  cleanedUsers: z.number(),
  freedSpace: z.number(),
  details: z.array(
    z.object({
      userId: z.number(),
      username: z.string(),
      freedSpace: z.number(),
    })
  ),
  /** 没清到的机器（不在线的 + 调用失败的） */
  skippedMachines: z.array(storageCleanupSkippedMachineSchema).optional(),
  /** 有进行中会话被机器端整户跳过的用户（type=shared 时不会有） */
  activeSkipped: z.array(storageCleanupActiveSkippedSchema).optional(),
});

export const storageCleanupAllResponseDataSchema = z.object({
  deletedCount: z.number(),
  freedSpace: z.number(),
  skippedMachines: z.array(storageCleanupSkippedMachineSchema).optional(),
});

export const storageSystemStatsResponseDataSchema = z.object({
  totalUsers: z.number(),
  totalStorageSize: z.number(),
  uploadsSize: z.number(),
  screenshotsSize: z.number(),
  tempSize: z.number(),
  userStorageSize: z.number(),
  offlineMachines: z.number().optional(),
  /** 在线但这次没统计到的机器数（旧版机器端回 UNIMPLEMENTED 或响应超时） */
  failedMachines: z.number().optional(),
});

export async function adminApiStorageRoutes(fastify: FastifyInstance): Promise<void> {
  const authenticate = createAuthenticate(fastify);

  fastify.get(
    '/api/admin/storage/stats',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(storageStatsQueryInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: storageStatsResponseDataSchema,
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'storage'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const query = storageStatsQuerySchema.parse(request.query);

      const result = await AdminStorageService.getStorageStats(query);

      return reply.send({
        success: true,
        data: result,
      });
    })
  );

  fastify.post(
    '/api/admin/storage/cleanup',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(storageCleanupInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: storageCleanupResponseDataSchema,
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'storage'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const adminId = request.user?.id;
      const { userIds, type } = storageCleanupBodySchema.parse(request.body);

      const result = await AdminStorageService.cleanupUserData(userIds, type, adminId || 0);

      return reply.send({
        success: true,
        data: result,
      });
    })
  );

  fastify.post(
    '/api/admin/storage/cleanup-all',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(storageCleanupAllInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: storageCleanupAllResponseDataSchema,
            })
          ),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'storage'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const adminId = request.user?.id;
      const { days } = storageCleanupAllBodySchema.parse(request.body);

      const result = await AdminStorageService.cleanupAllOldData(days, adminId || 0);

      return reply.send({
        success: true,
        data: result,
      });
    })
  );

  fastify.get(
    '/api/admin/storage/system-stats',
    {
      onRequest: [authenticate],
      schema: {
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: storageSystemStatsResponseDataSchema,
            })
          ),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin', 'storage'],
      },
    },
    tryCatchWrapper(async (_request: FastifyRequest, reply: FastifyReply) => {
      const stats = await AdminStorageService.getSystemStorageStats();

      return reply.send({
        success: true,
        data: stats,
      });
    })
  );
}
