import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { zodToJsonSchema } from '../../utils/json-schema.js';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import { z } from 'zod';
import {
  adminCreateUserRequestSchema,
  adminCreateUserResponseSchema,
  adminGetUserResponseSchema,
  adminGetUsersResponseSchema,
  userListQuerySchema,
  adminUpdateUserInputSchema,
  adminUpdateUserRequestSchema,
  adminUpdateUserResponseSchema,
  adminDeleteUserResponseSchema,
  adminAddCreditsRequestSchema,
  adminAddCreditsInputSchema,
  adminAddCreditsResponseSchema,
  adminUserExportQueryInputSchema,
  adminUserExportQuerySchema,
  adminBatchDeleteUsersInputSchema,
  adminBatchDeleteUsersSchema,
  adminBatchRechargeInputSchema,
  adminBatchRechargeSchema,
  errorResponseSchema,
  idParamSchema,
  numericIdParamSchema,
} from '../../schemas/index.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import { createAuthenticate } from './authenticate.js';
import * as UserService from '../../services/user.service.js';
import { sendSuccess, sendError, sendCreated, getSafeErrorMessage } from '../../utils/response.js';
import { tryCatchWrapper } from '../../utils/try-catch-wrapper.js';

function toIsoString(value: Date | string | number | null | undefined): string {
  if (!value) return '';
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function adminApiUserRoutes(fastify: FastifyInstance): Promise<void> {
  const authenticate = createAuthenticate(fastify);

  fastify.post(
    '/api/admin/users',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(adminCreateUserRequestSchema),
        response: {
          201: zodToJsonSchema(adminCreateUserResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          409: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const adminId = request.user?.id;
        const body = adminCreateUserRequestSchema.parse(request.body);

        const user = await UserService.createUser(
          {
            username: body.username,
            email: body.email,
            password: body.password,
            role: body.role,
            credits: body.credits,
          },
          adminId
        );

        return sendCreated(
          reply,
          {
            id: user.id,
            username: user.username,
            email: user.email,
            role: user.role,
            status: user.status,
            credits: user.credits,
            api_key: user.api_key,
          },
          '用户创建成功'
        );
      } catch (error: unknown) {
        if (error instanceof z.ZodError) {
          return sendError(reply, '无效的请求数据: ' + formatZodIssues(error), 400);
        }
        request.log.error({ err: error }, '创建用户失败');
        const message = error instanceof Error ? error.message : '未知错误';
        const statusCode = message.includes('已存在') ? 409 : 500;
        const userMessage = statusCode === 409 ? '用户名已存在' : '创建用户失败';
        return sendError(reply, userMessage, statusCode);
      }
    }
  );

  fastify.get(
    '/api/admin/users',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(userListQuerySchema),
        response: {
          200: zodToJsonSchema(adminGetUsersResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const query = userListQuerySchema.parse(request.query);

        const users = await UserService.listUsers({
          page: query.page,
          limit: query.limit,
          sort: query.sort || 'created_at',
          order: query.order || 'desc',
          search: query.search,
          role: query.role as import('@shared/types/index.js').UserRole | undefined,
          status: query.status as import('@shared/types/index.js').UserStatus | undefined,
        });

        const sanitizedUsers = users.items.map((user) => ({
          id: user.id,
          username: user.username,
          email: user.email,
          role: user.role,
          status: user.status,
          credits: user.credits,
          created_at: toIsoString(user.created_at),
          has_api_key: Boolean(user.api_key),
          allow_cloud: Number(user.allow_cloud ?? 0) === 1,
        }));

        return sendSuccess(reply, {
          ...users,
          items: sanitizedUsers,
        });
      } catch (error: unknown) {
        if (error instanceof z.ZodError) {
          return sendError(reply, '无效的查询参数: ' + error.errors.map((e) => e.message).join(', '), 400);
        }
        request.log.error({ err: error }, '获取用户列表失败');
        return sendError(reply, '获取用户列表失败: ' + getSafeErrorMessage(error), 500);
      }
    }
  );

  fastify.get(
    '/api/admin/users/:id',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        response: {
          200: zodToJsonSchema(adminGetUserResponseSchema),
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

      const user = await UserService.getUserById(userId);
      if (!user) {
        return sendError(reply, '用户不存在', 404);
      }

      return sendSuccess(reply, {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        status: user.status,
        credits: user.credits,
        webhook_url: user.webhook_url,
        api_key: user.api_key,
        allow_cloud: Number(user.allow_cloud ?? 0) === 1,
        created_at: toIsoString(user.created_at),
      });
    })
  );

  fastify.put(
    '/api/admin/users/:id',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        body: zodToRequestSchema(adminUpdateUserInputSchema),
        response: {
          200: zodToJsonSchema(adminUpdateUserResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const adminId = request.user?.id;
      const { id: userId } = numericIdParamSchema.parse(request.params);
      const body = adminUpdateUserRequestSchema.parse(request.body);

      const updatedUser = await UserService.updateUser(
        userId,
        {
          email: body.email,
          role: body.role,
          status: body.status,
          webhook_url: body.webhook_url,
          allowCloud: body.allowCloud,
          password: body.password,
        },
        adminId
      );

      if (!updatedUser) {
        return sendError(reply, '用户不存在', 404);
      }

      return sendSuccess(
        reply,
        {
          id: updatedUser.id,
          username: updatedUser.username,
          email: updatedUser.email,
          role: updatedUser.role,
          status: updatedUser.status,
          credits: updatedUser.credits,
          webhook_url: updatedUser.webhook_url,
          allow_cloud: Number(updatedUser.allow_cloud ?? 0) === 1,
        },
        '用户更新成功'
      );
    })
  );

  fastify.delete(
    '/api/admin/users/:id',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        response: {
          200: zodToJsonSchema(adminDeleteUserResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
          409: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const adminId = request.user?.id;
        const { id: userId } = numericIdParamSchema.parse(request.params);

        await UserService.deleteUser(userId, adminId);

        return sendSuccess(reply, null, '用户删除成功');
      } catch (error: unknown) {
        if (error instanceof z.ZodError) {
          return sendError(reply, '无效的用户 ID', 400);
        }
        request.log.error({ err: error }, '删除用户失败');
        const message = error instanceof Error ? error.message : '未知错误';
        if (message.includes('不允许删除管理员')) {
          return sendError(reply, message, 403);
        }
        if (message.includes('不存在')) {
          return sendError(reply, message, 404);
        }
        if (message.includes('活跃会话')) {
          return sendError(reply, 'user_has_active_sessions', 409);
        }
        return sendError(reply, '删除用户失败: ' + message, 500);
      }
    }
  );

  fastify.post(
    '/api/admin/users/:id/credits',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        body: zodToRequestSchema(adminAddCreditsInputSchema),
        response: {
          200: zodToJsonSchema(adminAddCreditsResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['admin'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const adminId = request.user?.id;
      const { id: userId } = numericIdParamSchema.parse(request.params);
      const { amount, reason } = adminAddCreditsRequestSchema.parse(request.body);

      const updatedUser = await UserService.addCredits(userId, amount, adminId, reason);
      if (!updatedUser) {
        return sendError(reply, '用户不存在', 404);
      }

      return sendSuccess(
        reply,
        {
          id: updatedUser.id,
          username: updatedUser.username,
          credits: updatedUser.credits,
        },
        '点数添加成功'
      );
    })
  );

  fastify.post(
    '/api/admin/users/:id/reset-api-key',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              message: z.string(),
              data: z.object({
                id: z.number(),
                api_key: z.string(),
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
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const adminId = request.user?.id;
        const { id: userId } = numericIdParamSchema.parse(request.params);

        const newApiKey = await UserService.resetApiKey(userId, adminId);

        return sendSuccess(reply, { id: userId, api_key: newApiKey }, 'API Key 重置成功');
      } catch (error: unknown) {
        if (error instanceof z.ZodError) {
          return sendError(reply, '无效的用户 ID', 400);
        }
        request.log.error({ err: error }, '重置 API Key 失败');
        const message = error instanceof Error ? error.message : '未知错误';
        if (message.includes('不存在')) {
          return sendError(reply, message, 404);
        }
        return sendError(reply, '重置 API Key 失败: ' + message, 500);
      }
    }
  );

  fastify.get(
    '/api/admin/users/export',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(adminUserExportQueryInputSchema),
        tags: ['admin'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const query = adminUserExportQuerySchema.parse(request.query);

      const csvContent = await UserService.exportUsersCsv(query);

      const date = new Date().toISOString().split('T')[0];
      const filename = `users_${date}.csv`;

      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
        .send(csvContent);
    })
  );

  fastify.get(
    '/api/admin/users/:id/session-stats',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                total_sessions: z.number(),
                total_duration: z.number(),
                total_credits_used: z.number(),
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

      const user = await UserService.getUserById(userId);
      if (!user) {
        return sendError(reply, '用户不存在', 404);
      }

      const stats = await UserService.getUserSessionStats(userId);
      return sendSuccess(reply, stats);
    })
  );

  fastify.post(
    '/api/admin/users/batch-delete',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(adminBatchDeleteUsersInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              message: z.string(),
              data: z.object({
                deleted: z.array(z.number()),
                failed: z.array(
                  z.object({
                    userId: z.number(),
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
      const { userIds } = adminBatchDeleteUsersSchema.parse(request.body);

      const result = await UserService.batchDeleteUsers(userIds, adminId);

      return sendSuccess(
        reply,
        result,
        `成功删除 ${result.deleted.length} 个用户${result.failed.length > 0 ? `，${result.failed.length} 个失败` : ''}`
      );
    })
  );

  fastify.post(
    '/api/admin/users/batch-recharge',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(adminBatchRechargeInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              message: z.string(),
              data: z.object({
                recharged: z.array(z.number()),
                failed: z.array(
                  z.object({
                    userId: z.number(),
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
      const { userIds, credits, reason } = adminBatchRechargeSchema.parse(request.body);

      const result = await UserService.batchRecharge(userIds, credits, adminId, reason);

      return sendSuccess(
        reply,
        result,
        `成功为 ${result.recharged.length} 个用户充值${result.failed.length > 0 ? `，${result.failed.length} 个失败` : ''}`
      );
    })
  );
}
