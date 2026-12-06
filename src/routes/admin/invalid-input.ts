import { FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { formatZodIssues } from '@shared/utils/validation.js';

/**
 * 页面路由的入参校验失败（ZodError）：flash 原因并重定向回列表页。
 * EJS 页面出错一直是 flash + 重定向，这里保持不变，不走全局处理器的 JSON 400。
 * 不是 ZodError 时返回 null，交给调用方原有的兜底逻辑。
 */
export function redirectInvalidInput(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  redirectTo: string,
  label = '查询参数无效'
): FastifyReply | null {
  if (!(error instanceof ZodError)) return null;
  request.flash('error', `${label}: ${formatZodIssues(error)}`);
  return reply.redirect(redirectTo);
}
