import { z } from 'zod';
import { SessionStatus } from '@shared/types/index.js';
import { MAX_VIEWPORT_EDGE } from '@shared/validation/browser-options.js';
import { isValidTimezone } from '@shared/validation/timezone.js';

// disconnected = 客户端已断开但机器仍在 DISCONNECTION_TIMEOUT 保活期内保留浏览器，允许重新接入；
// closed/expired/error/completed 为终态，浏览器已不存在。
export function isSessionReconnectable(status: SessionStatus): boolean {
  return (
    status === SessionStatus.CREATED || status === SessionStatus.CONNECTED || status === SessionStatus.DISCONNECTED
  );
}

/**
 * 查询串里的布尔值。不能用 z.coerce.boolean()：它走的是 Boolean(value)，"false" 和 "0" 都会变成 true。
 */
const queryBoolean = z.enum(['true', 'false', '1', '0']).transform((value) => value === 'true' || value === '1');

const queryDimension = z.coerce.number().int().positive().max(MAX_VIEWPORT_EDGE);

const queryTimezone = z.string().refine(isValidTimezone, {
  message: '无效的时区（需为 IANA 时区名，如 Asia/Shanghai）',
});

/** /ws/connect 的查询参数（新建会话并直连） */
export const wsConnectQuerySchema = z.object({
  apiKey: z.string().min(1),
  width: queryDimension.optional(),
  height: queryDimension.optional(),
  proxy: z.string().optional(),
  proxyBypass: z.string().optional(),
  userAgent: z.string().optional(),
  cookies: z.record(z.string(), z.string()).optional(),
  localStorage: z.record(z.string(), z.string()).optional(),
  sharedUserData: queryBoolean.optional(),
  timezone: queryTimezone.optional(),
});

export type WsConnectQuery = z.infer<typeof wsConnectQuerySchema>;

/** /ws/connect 重接已有会话的查询参数 */
export const existingSessionQuerySchema = z.object({
  sessionId: z.string().min(1),
  token: z.string().optional(),
});

export type ExistingSessionQuery = z.infer<typeof existingSessionQuerySchema>;
