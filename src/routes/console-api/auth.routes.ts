import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  consoleLoginBodySchema,
  consoleLoginResponseSchema,
  consoleLogoutResponseSchema,
} from '../../schemas/console.schema.js';
import { errorResponseSchema } from '../../schemas/common.schema.js';
import { zodToJsonSchema } from '../../utils/json-schema.js';
import { zodToRequestSchema } from '../../schemas/route-schema.js';
import { consoleLogin, consoleLogout } from '../../controllers/console/auth.controller.js';
import { getLoginRateLimitMax } from '../../config/rate-limit.js';

const consoleAuthRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // 登录并种 Cookie：复用 webLogin（校验密码、账号状态、签发 JWT、写 login 操作日志）。
  // 限流与三个现有登录路由同口径：上限来自 RATE_LIMIT_LOGIN_MAX（不设时 5 次/分钟）。
  // 401 文案由控制器写死（用户名或密码错误 / 账户已被禁用），不走 getSafeErrorMessage。
  fastify.post(
    '/api/auth/session',
    {
      config: {
        rateLimit: {
          max: getLoginRateLimitMax(),
          timeWindow: '1 minute',
        },
      },
      schema: {
        body: zodToRequestSchema(consoleLoginBodySchema),
        response: {
          200: zodToJsonSchema(consoleLoginResponseSchema),
          400: zodToJsonSchema(errorResponseSchema),
          401: zodToJsonSchema(errorResponseSchema),
          500: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['console'],
      },
    },
    consoleLogin
  );

  // 登出：清除 Cookie。公开接口（没登录也可以调），公开路由白名单登记在 auth-hook-consistency.test.ts
  fastify.delete(
    '/api/auth/session',
    {
      schema: {
        response: {
          200: zodToJsonSchema(consoleLogoutResponseSchema),
          500: zodToJsonSchema(errorResponseSchema),
        },
        tags: ['console'],
      },
    },
    consoleLogout
  );
};

export default consoleAuthRoutes;
