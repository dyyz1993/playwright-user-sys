import { FastifyReply } from 'fastify';
import { ApiResponse, PaginatedResponse } from '@shared/types/index.js';

// 成功响应
export function success<T>(data: T, message?: string): ApiResponse<T> {
  return {
    success: true,
    data,
    message,
  };
}

// 错误响应
export function error(message: string, _statusCode: number = 400): ApiResponse {
  return {
    success: false,
    error: message, // 使用 "error" 字段而不是 "message" 以匹配 errorResponseSchema
  };
}

// 发送成功响应
export function sendSuccess<T>(reply: FastifyReply, data: T, message?: string, statusCode: number = 200): FastifyReply {
  return reply.status(statusCode).send(success(data, message));
}

// 发送错误响应
export function sendError(reply: FastifyReply, message: string, statusCode: number = 400): FastifyReply {
  return reply.status(statusCode).send(error(message, statusCode));
}

// 发送分页响应
export function sendPaginated<T>(reply: FastifyReply, data: PaginatedResponse<T>): FastifyReply {
  return reply.status(200).send(success(data));
}

// 发送创建成功响应
export function sendCreated<T>(reply: FastifyReply, data: T, message?: string): FastifyReply {
  return sendSuccess(reply, data, message, 201);
}

// 发送无内容响应
export function sendNoContent(reply: FastifyReply): FastifyReply {
  return reply.status(204).send();
}

export function logAndSendError(
  request: { log: { error: (_obj: Record<string, unknown>, _msg: string) => void } },
  reply: FastifyReply,
  error: unknown,
  message: string,
  statusCode: number = 500
): FastifyReply {
  request.log.error({ err: error }, message);
  return sendError(reply, message, statusCode);
}

/** 「暂时不可用、稍后重试」的容量类错误：都带 retryAfterMs（毫秒），见 NoCapacityError / AllMachinesOverloadedError / AllMachinesTrippedError */
const CAPACITY_ERROR_NAMES = new Set(['NoCapacityError', 'AllMachinesOverloadedError', 'AllMachinesTrippedError']);

/** 默认建议重试时间（毫秒）：过载读数和空闲回收都要几十秒才会变化 */
const DEFAULT_RETRY_AFTER_MS = 30000;

/**
 * 是容量类错误时返回建议的重试时间（毫秒），否则 null。
 * 按错误类名 + retryAfterMs 识别而不 import 错误类：这个文件被几乎所有 controller 引用，
 * 不能为了它把 session.service / machine.model（以及数据库配置）一起拉进来。
 */
export function getCapacityRetryAfterMs(error: unknown): number | null {
  if (!(error instanceof Error) || !CAPACITY_ERROR_NAMES.has(error.name)) {
    return null;
  }
  const retryAfterMs = (error as { retryAfterMs?: unknown }).retryAfterMs;
  return typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : null;
}

/**
 * 回 503 并带 Retry-After（秒，向上取整）：用于「暂时不可用」而不是服务器出错的场景，
 * 让客户端 / SDK 知道可以重试、多久后重试。
 */
export function toRetryAfterSeconds(retryAfterMs: number = DEFAULT_RETRY_AFTER_MS): string {
  return String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
}

export function sendServiceUnavailable(
  reply: FastifyReply,
  message: string,
  retryAfterMs: number = DEFAULT_RETRY_AFTER_MS
): FastifyReply {
  reply.header('Retry-After', toRetryAfterSeconds(retryAfterMs));
  return sendError(reply, message, 503);
}

export function getSafeErrorMessage(error: unknown): string {
  if (process.env.NODE_ENV === 'production') {
    return '服务器内部错误';
  }
  return error instanceof Error ? error.message : String(error);
}

export default {
  success,
  error,
  sendSuccess,
  sendError,
  sendServiceUnavailable,
  sendPaginated,
  sendCreated,
  sendNoContent,
  logAndSendError,
  getSafeErrorMessage,
};
