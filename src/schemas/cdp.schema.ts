import { z } from 'zod';

/** API Key 长度上限：真实 key 是 uuid（36 字符），256 足够宽，只为挡超长垃圾 */
export const MAX_API_KEY_LENGTH = 256;

export const apiKeySchema = z.string().min(1, 'API Key required').max(MAX_API_KEY_LENGTH, 'Invalid API Key');

export const apiKeyQuerySchema = z.object({
  apiKey: z.string().optional(),
});

export const apiKeyHeaderSchema = z.object({
  'x-api-key': z.string().optional(),
});

/**
 * Host 头会被原样拼进 webSocketDebuggerUrl 返回给客户端，
 * 只放行 host[:port] 的字符集，防换行 / 路径分隔符之类的注入。
 */
export const HOST_PATTERN = /^[A-Za-z0-9.:[\]-]+$/;

export const hostHeaderSchema = z.string().regex(HOST_PATTERN);

export const cdpSessionIdParamSchema = z.object({
  sessionId: z.string().uuid('Invalid sessionId'),
});

export type CdpSessionIdParam = z.infer<typeof cdpSessionIdParamSchema>;
