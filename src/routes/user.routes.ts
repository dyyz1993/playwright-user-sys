import { FastifyInstance, RouteHandlerMethod } from 'fastify';
import userController from '../controllers/user.controller.js';
import { sendSuccess, sendError } from '../utils/response.js';
import { tryCatchWrapper } from '../utils/try-catch-wrapper.js';
import { userDetailSchema } from '../schemas/index.js';
import {
  createUserRequestSchema,
  createUserResponseSchema,
  paginationQuerySchema,
  paginatedResponseSchema,
  userListItemSchema,
  idParamSchema,
  updateUserRequestSchema,
  updateUserResponseSchema,
  resetApiKeyResponseSchema,
  errorResponseSchema,
  nullSchema,
  successResponseSchema,
  updateProfileInputSchema,
  updateProfileRequestSchema,
  changePasswordRequestSchema,
} from '../schemas/index.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import { ZodError } from 'zod';
import { zodToJsonSchema } from '../utils/json-schema.js';
import type { z } from 'zod';
import { zodToRequestSchema } from '../schemas/route-schema.js';
import * as UserService from '../services/user.service.js';
import { verifyPasswordWithMigration, hashPassword } from '../utils/auth.js';

function toISO(v: Date | string | null | undefined): string | null {
  if (v === undefined) return null;
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

export default async function userRoutes(fastify: FastifyInstance) {
  fastify.get(
    '/me',
    {
      onRequest: [fastify.verifyApiKey],
      schema: {
        response: {
          200: zodToJsonSchema(successResponseSchema(userDetailSchema.omit({ status: true }))),
          401: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      const userId = request.user?.id;
      if (!userId) {
        return sendError(reply, '用户未认证', 401);
      }

      const user = await UserService.getUserById(userId);
      if (!user) {
        return sendError(reply, '用户不存在', 404);
      }

      return sendSuccess(reply, {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        credits: user.credits,
        webhook_url: user.webhook_url,
        api_key: user.api_key,
        created_at: toISO(user.created_at),
      });
    })
  );

  fastify.post(
    '/me/apikey/regenerate',
    {
      config: {
        rateLimit: { max: 5, timeWindow: '1 minute' },
      },
      onRequest: [fastify.verifyJWT],
      schema: {
        response: {
          200: zodToJsonSchema(resetApiKeyResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      const userId = request.user?.id;
      if (!userId) {
        return sendError(reply, '用户未认证', 401);
      }

      const user = await UserService.getUserById(userId);
      if (!user) {
        return sendError(reply, '用户不存在', 404);
      }

      const apiKey = await UserService.resetApiKey(userId);

      return sendSuccess(reply, { api_key: apiKey });
    })
  );

  fastify.put(
    '/me',
    {
      onRequest: [fastify.verifyJWT],
      schema: {
        body: zodToRequestSchema(updateProfileInputSchema),
        response: {
          // api_key 不再随 /api/users/me 下发（旧个人资料页已下线，新后台按需取回）
          200: zodToJsonSchema(successResponseSchema(userDetailSchema.omit({ status: true, api_key: true }))),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      const userId = request.user?.id;
      if (!userId) {
        return sendError(reply, '用户未认证', 401);
      }

      let body: z.infer<typeof updateProfileRequestSchema>;
      try {
        body = updateProfileRequestSchema.parse(request.body);
      } catch (error: unknown) {
        // tryCatchWrapper 只回第一条 issue 且不带前缀；这里自己拼文案，和其它接口的 400 格式保持一致
        if (error instanceof ZodError) {
          return sendError(reply, '无效的请求数据: ' + formatZodIssues(error), 400);
        }
        throw error;
      }

      // 没传的字段不更新（undefined），传 null / 空串表示清空
      const updateData: Record<string, unknown> = {};
      if (body.email !== undefined) updateData.email = body.email;
      if (body.webhook_url !== undefined) updateData.webhook_url = body.webhook_url;

      const updatedUser = await UserService.updateUser(userId, updateData);
      if (!updatedUser) {
        return sendError(reply, '更新用户信息失败', 500);
      }

      return sendSuccess(reply, {
        id: updatedUser.id,
        username: updatedUser.username,
        email: updatedUser.email,
        role: updatedUser.role,
        credits: updatedUser.credits,
        webhook_url: updatedUser.webhook_url,
        // api_key 不再随 PUT /api/users/me 下发（F-13）
        created_at: toISO(updatedUser.created_at),
      });
    })
  );

  fastify.put(
    '/me/password',
    {
      config: {
        rateLimit: { max: 5, timeWindow: '1 minute' },
      },
      onRequest: [fastify.verifyJWT],
      schema: {
        body: zodToRequestSchema(changePasswordRequestSchema),
        response: {
          200: zodToJsonSchema(successResponseSchema(nullSchema)),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],
      },
    },
    tryCatchWrapper(async (request, reply) => {
      const userId = request.user?.id;
      if (!userId) {
        return sendError(reply, '用户未认证', 401);
      }

      const { current_password, new_password } = changePasswordRequestSchema.parse(request.body);

      const user = await UserService.getUserById(userId);
      if (!user) {
        return sendError(reply, '用户不存在', 404);
      }

      const { valid: isPasswordValid, needsMigration } = await verifyPasswordWithMigration(
        current_password,
        user.password
      );

      if (!isPasswordValid) {
        return sendError(reply, '当前密码错误', 401);
      }

      if (needsMigration) {
        request.log.info({ userId: user.id }, 'Password migrated from SHA-256 to bcrypt during password change');
      }

      const hashedPassword = await hashPassword(new_password);

      await UserService.updateUser(userId, { password: hashedPassword });

      return sendSuccess(reply, { message: '密码修改成功' });
    })
  );

  fastify.post(
    '/',
    {
      onRequest: [fastify.verifyJWT, fastify.verifyAdmin],
      schema: {
        body: zodToRequestSchema(createUserRequestSchema),
        response: {
          201: zodToJsonSchema(createUserResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          409: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],

        security: [{ bearerAuth: [] }],
      },
    },
    userController.createUser as RouteHandlerMethod
  );

  fastify.get(
    '/',
    {
      onRequest: [fastify.verifyJWT, fastify.verifyAdmin],
      schema: {
        querystring: zodToRequestSchema(paginationQuerySchema),
        response: {
          200: zodToJsonSchema(paginatedResponseSchema(userListItemSchema)),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],
        security: [{ bearerAuth: [] }],
      },
    },
    userController.getAllUsers as RouteHandlerMethod
  );

  fastify.get(
    '/:id',
    {
      onRequest: [fastify.verifyJWT, fastify.verifyAdmin],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        response: {
          200: zodToJsonSchema(successResponseSchema(userDetailSchema)),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],
        security: [{ bearerAuth: [] }],
      },
    },
    userController.getUserById as RouteHandlerMethod
  );

  fastify.put(
    '/:id',
    {
      onRequest: [fastify.verifyJWT, fastify.verifyAdmin],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        body: zodToRequestSchema(updateUserRequestSchema),
        response: {
          200: zodToJsonSchema(updateUserResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],
        security: [{ bearerAuth: [] }],
      },
    },
    userController.updateUser as RouteHandlerMethod
  );

  fastify.post(
    '/:id/reset-api-key',
    {
      onRequest: [fastify.verifyJWT, fastify.verifyAdmin],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        response: {
          200: zodToJsonSchema(resetApiKeyResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],
        security: [{ bearerAuth: [] }],
      },
    },
    userController.resetApiKey as RouteHandlerMethod
  );

  fastify.delete(
    '/:id',
    {
      onRequest: [fastify.verifyJWT, fastify.verifyAdmin],
      schema: {
        params: zodToRequestSchema(idParamSchema),
        response: {
          204: zodToJsonSchema(nullSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          403: zodToJsonSchema(errorResponseSchema),
          404: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['users'],
        security: [{ bearerAuth: [] }],
      },
    },
    userController.deleteUser as RouteHandlerMethod
  );
}
