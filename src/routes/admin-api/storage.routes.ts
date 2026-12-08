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
              data: z.object({
                users: z.array(
                  z.object({
                    userId: z.number(),
                    username: z.string(),
                    sessionsSize: z.number(),
                    sharedSize: z.number(),
                    totalSize: z.number(),
                    sessionsCount: z.number(),
                    isOverLimit: z.boolean(),
                  })
                ),
                total: z.number(),
                page: z.number(),
                limit: z.number(),
              }),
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
              data: z.object({
                cleanedUsers: z.number(),
                freedSpace: z.number(),
                details: z.array(
                  z.object({
                    userId: z.number(),
                    username: z.string(),
                    freedSpace: z.number(),
                  })
                ),
              }),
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
              data: z.object({
                deletedCount: z.number(),
                freedSpace: z.number(),
              }),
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
              data: z.object({
                totalUsers: z.number(),
                totalStorageSize: z.number(),
                uploadsSize: z.number(),
                screenshotsSize: z.number(),
                tempSize: z.number(),
                userStorageSize: z.number(),
              }),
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
