import { z } from 'zod';

/** 单个 IP：IPv4 或 IPv6，不接受端口 / 掩码 */
const ipSchema = z.string().ip({ message: 'x-forwarded-for 包含非法 IP 地址' });

/** x-forwarded-for：逗号分隔的 IP 列表，每一段都必须是合法 IP */
export const forwardedForHeaderSchema = z
  .string()
  .transform((value) => value.split(',').map((segment) => segment.trim()))
  .pipe(z.array(ipSchema).min(1));

/** 取第一段作为客户端 IP（原有逻辑：split(',')[0].trim()） */
export const clientIpSchema = forwardedForHeaderSchema.transform((segments) => segments[0]);

export const demoSessionIdParamSchema = z.object({
  id: z.string().uuid('无效的 sessionId'),
});

export type DemoSessionIdParam = z.infer<typeof demoSessionIdParamSchema>;

export const demoSessionBodySchema = z.object({
  sessionId: z.string().uuid('无效的 sessionId'),
});

export type DemoSessionBody = z.infer<typeof demoSessionBodySchema>;
