import { z } from 'zod';
import { PLAYGROUND_ENDPOINTS } from './api';
import { DEFAULT_ENDPOINT_ID } from './constants';

const endpointIds = new Set(PLAYGROUND_ENDPOINTS.map((endpoint) => endpoint.id));

/**
 * /playground 的地址栏参数：
 * - ep：右栏显示哪个端点（目录里的 id）。不认识的值（目录以后删了某个端点，旧链接还在）回落到默认端点，不报错
 * - user：只在打开页面时用一次——自动打开「快速创建会话」并预选该用户，之后从地址栏里删掉
 */
export const playgroundParamsSchema = z.object({
  ep: z
    .string()
    .trim()
    .max(64)
    .refine((id) => endpointIds.has(id))
    .catch(DEFAULT_ENDPOINT_ID),
  user: z.coerce.number().int().min(1).optional().catch(undefined),
});

export type PlaygroundParams = z.infer<typeof playgroundParamsSchema>;
