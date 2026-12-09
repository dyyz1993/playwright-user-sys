import { z } from 'zod';

/**
 * 限流上限的解析与读取（任务 B-06）。
 *
 * - RATE_LIMIT_MAX：全局限流上限（次/分钟/IP），默认 100（src/plugins/index.ts 注册 @fastify/rate-limit 时读取）
 * - RATE_LIMIT_LOGIN_MAX：登录接口的路由级限流上限（次/分钟/IP），默认 5
 *   （三个登录路由的 config.rateLimit.max：POST /login、POST /api/admin/login、POST /api/auth/session；旧 POST /admin/login 已随旧后台删除）
 *
 * 环境变量在 src/config/env.ts 里登记成原始字符串：值不合法时不阻止启动，
 * 而是回落到默认值并打一条警告（带变量名和原始值）。端到端环境把两个变量都设成 10000。
 * 全仓库只在这里读这两个 process.env，其它代码一律走下面的 get 函数。
 */

const DEFAULT_GLOBAL_RATE_LIMIT_MAX = 100;
const DEFAULT_LOGIN_RATE_LIMIT_MAX = 5;

/** 与 env.ts 其它数值变量同一套校验口径：能 coerce 成正整数才算合法 */
const rateLimitMaxSchema = z.coerce.number().int().positive();

function parseRateLimitMax(raw: string | undefined, envName: string, fallback: number): number {
  // 空字符串 / 纯空白按未设置处理（与 env.ts unsetIfBlank 的口径一致），静默取默认值
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = rateLimitMaxSchema.safeParse(raw);
  if (!parsed.success) {
    console.warn(`[env] ${envName} 取值无效（需要正整数），回落到默认值 ${fallback}: "${raw}"`);
    return fallback;
  }
  return parsed.data;
}

/** 解析全局限流上限：不设 → 100；正整数 → 原值；非法值 → 100 并打一条警告 */
export function resolveRateLimitMax(raw: string | undefined): number {
  return parseRateLimitMax(raw, 'RATE_LIMIT_MAX', DEFAULT_GLOBAL_RATE_LIMIT_MAX);
}

/** 解析登录限流上限：不设 → 5；正整数 → 原值；非法值 → 5 并打一条警告 */
export function resolveLoginRateLimitMax(raw: string | undefined): number {
  return parseRateLimitMax(raw, 'RATE_LIMIT_LOGIN_MAX', DEFAULT_LOGIN_RATE_LIMIT_MAX);
}

/** 全局限流上限：插件注册阶段调用时才读取（测试会在 import 之后改环境变量） */
export function getGlobalRateLimitMax(): number {
  return resolveRateLimitMax(process.env.RATE_LIMIT_MAX);
}

/** 登录限流上限：路由注册阶段调用时才读取 */
export function getLoginRateLimitMax(): number {
  return resolveLoginRateLimitMax(process.env.RATE_LIMIT_LOGIN_MAX);
}
