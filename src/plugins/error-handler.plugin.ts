import { FastifyInstance, FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { ZodError } from 'zod';
import { formatZodIssues } from '@shared/utils/validation.js';

/**
 * 自定义错误处理插件
 * 确保所有错误响应都包含 success 字段
 */
export default fp(async function (fastify: FastifyInstance) {
  // 设置全局错误处理器
  fastify.setErrorHandler(function (error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
    // handler 里 schema.parse() 抛出的 Zod 错误：一律 400，不要落成 500
    if (error instanceof ZodError) {
      return reply.status(400).send({
        success: false,
        error: '无效的请求数据: ' + formatZodIssues(error),
      });
    }

    // 校验类错误（4xx）是客户端问题，按 warn 记；其余才算服务端异常
    const isValidationError = Boolean(error.validation) || error.statusCode === 400;
    if (isValidationError) {
      request.log.warn(error);
    } else {
      request.log.error(error);
    }

    // 处理 Content-Type 错误
    if (error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY') {
      // 对于 DELETE 请求，允许空请求体
      if (request.method === 'DELETE') {
        request.body = {};
        return;
      }

      return reply.status(400).send({
        success: false,
        error: '请求体不能为空',
      });
    }

    // 处理验证错误
    if (error.validation) {
      // 未知字段：把字段名带进文案（Ajv 不再悄悄删字段之后，这条路才真正会走到）
      const unknownFields = error.validation
        .filter((item) => item.keyword === 'additionalProperties')
        .map((item) => String((item.params as Record<string, unknown>).additionalProperty));
      const uniqueUnknown = Array.from(new Set(unknownFields));
      return reply.status(400).send({
        success: false,
        error: uniqueUnknown.length ? `请求参数验证失败: 包含未知字段 ${uniqueUnknown.join(', ')}` : '请求参数验证失败',
        details: error.validation,
      });
    }

    // 处理其他错误
    const statusCode = error.statusCode || 500;
    const message =
      statusCode >= 500 && process.env.NODE_ENV === 'production'
        ? 'Internal Server Error'
        : error.message || '服务器内部错误';

    return reply.status(statusCode).send({
      success: false,
      error: message,
    });
  });
});
