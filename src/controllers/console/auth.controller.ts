import type { FastifyReply, FastifyRequest } from 'fastify';
import { webLogin } from '../../services/auth.service.js';
import { sendError, sendSuccess } from '../../utils/response.js';
import { consoleLoginBodySchema } from '../../schemas/console.schema.js';

/**
 * 登录服务抛出的两类业务错误的原文（src/services/auth.service.ts）。
 * 文案写死在这里按原文对应回 401：不能交给 getSafeErrorMessage 兜底，
 * 它在生产环境对任何错误都回「服务器内部错误」，会把这两条文案吞掉。
 */
const LOGIN_ERROR_MESSAGES = ['用户名或密码错误', '账户已被禁用'] as const;

/** Cookie 有效期 7 天（setCookie 的 maxAge 单位是秒） */
const TOKEN_COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export async function consoleLogin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const { username, password } = consoleLoginBodySchema.parse(request.body);

  let result;
  try {
    result = await webLogin(username, password, request.ip);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if ((LOGIN_ERROR_MESSAGES as readonly string[]).includes(message)) {
      return sendError(reply, message, 401);
    }
    // 其余异常照常 500（全局错误处理器兜底）
    throw error;
  }

  const forwardedProto = request.headers['x-forwarded-proto'];
  const isHttps =
    request.protocol === 'https' || (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto) === 'https';
  reply.setCookie('token', result.token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: TOKEN_COOKIE_MAX_AGE_SECONDS,
    secure: isHttps,
  });

  return sendSuccess(reply, {
    user: {
      id: result.user.id,
      username: result.user.username,
      role: result.user.role,
    },
  });
}

export async function consoleLogout(_request: FastifyRequest, reply: FastifyReply): Promise<void> {
  reply.clearCookie('token', { path: '/' });
  return sendSuccess(reply, null);
}
