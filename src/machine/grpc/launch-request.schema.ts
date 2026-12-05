import path from 'path';
import { z } from 'zod';
import { MAX_BROWSER_ARGS, rejectDisallowedBrowserArgs } from '@shared/validation/browser-args.js';
import { requestViewportSchema } from '@shared/validation/browser-options.js';
import { isValidTimezone } from '@shared/validation/timezone.js';

/**
 * machine 侧 gRPC 入口的校验与归一（LaunchBrowser）。
 *
 * 这是 machine 的最后一道门：manager 的 REST / WS 入口校验过，但 gRPC 端口本身没有鉴权，
 * 不能假设到达这里的请求都经过 manager。session_id 会被拼进文件路径、关闭会话时还会对
 * 用户数据目录做递归删除，所以格式必须在这里卡死。
 *
 * proto 加载用了 `longs: String` + `defaults: true`，所以 int64 字段到这里是字符串，
 * 没传的字段带着默认值（'' / 0 / false / [] / null），下面统一归一成"没传就是 undefined"。
 */

const MAX_TEXT = 2048;

/** session id 由 manager 生成（uuid）；它会被拼进文件路径，所以只允许安全字符 */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** proto 默认值 '' 表示没传 */
const optionalText = (max = MAX_TEXT) =>
  z
    .string()
    .max(max)
    .transform((value) => (value === '' ? undefined : value))
    .optional();

/** int64 字段：线上是字符串，测试里可能是数字，两种都收 */
const wireNumber = z.union([z.string(), z.number()]).transform((value, ctx) => {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '不是合法的数字' });
    return z.NEVER;
  }
  return num;
});

const sameSiteByWireValue: Record<string, 'Strict' | 'Lax' | 'None'> = {
  strict: 'Strict',
  lax: 'Lax',
  none: 'None',
  // Playwright 导出 cookie 时可能写成 no_restriction
  no_restriction: 'None',
};

const cookieWireSchema = z
  .object({
    name: z.string().min(1).max(512),
    value: z.string().max(8192),
    domain: z.string().min(1).max(253),
    path: z.string().max(512),
    // proto int64 → 字符串。<= 0（含 Playwright 给会话 cookie 写的 -1）表示会话 cookie
    expires: wireNumber.optional(),
    http_only: z.boolean().optional(),
    secure: z.boolean().optional(),
    same_site: optionalText(32),
  })
  .transform((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expires !== undefined && cookie.expires > 0 ? cookie.expires : undefined,
    httpOnly: cookie.http_only,
    secure: cookie.secure,
    sameSite: cookie.same_site ? sameSiteByWireValue[cookie.same_site.toLowerCase()] : undefined,
  }));

const localStorageEntryWireSchema = z
  .object({
    name: z.string().min(1).max(512),
    value: z.string().max(65536),
  })
  .transform((entry) => ({ name: entry.name, value: entry.value }));

const originWireSchema = z
  .object({
    // origin 会被拿来 page.goto，只放行 http(s)
    origin: z
      .string()
      .max(2048)
      .refine((value) => /^https?:\/\//i.test(value), 'origin 必须是 http(s) 地址'),
    localStorage: z.array(localStorageEntryWireSchema).max(500).optional(),
  })
  .transform((origin) => ({ origin: origin.origin, localStorage: origin.localStorage ?? [] }));

const storageStateWireSchema = z
  .object({
    cookies: z.array(cookieWireSchema).max(500).optional(),
    origins: z.array(originWireSchema).max(100).optional(),
  })
  .transform((state) => ({ cookies: state.cookies ?? [], origins: state.origins ?? [] }));

const browserArgsWireSchema = z
  .array(z.string().max(200))
  .max(MAX_BROWSER_ARGS, `浏览器启动参数最多 ${MAX_BROWSER_ARGS} 个`)
  .superRefine((args, ctx) => {
    rejectDisallowedBrowserArgs(args).forEach((arg) => {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `不支持的浏览器启动参数: ${arg}（仅支持白名单内的参数）`,
        path: [args.indexOf(arg)],
      });
    });
  });

const launchOptionsWireSchema = z
  .object({
    user_agent: optionalText(),
    proxy: optionalText(),
    viewport: requestViewportSchema.nullable().optional(),
    args: browserArgsWireSchema.optional(),
    storage_state_path: optionalText(1024),
    storage_state: storageStateWireSchema.nullable().optional(),
    shared_user_data: z.boolean().optional(),
    // 已废弃：用户数据目录只由 userId / sessionId 推导（关闭会话时会对它做递归删除），所以这里直接忽略
    user_data_dir: z.unknown().optional(),
    timezone: optionalText().refine((value) => value === undefined || isValidTimezone(value), {
      message: '无效的时区（需为 IANA 时区名，如 Asia/Shanghai）',
    }),
    proxy_bypass: optionalText(),
  })
  .nullable()
  .transform((options) => ({
    userAgent: options?.user_agent,
    proxy: options?.proxy,
    viewport: options?.viewport ?? undefined,
    args: options?.args && options.args.length > 0 ? options.args : undefined,
    storageStatePath: options?.storage_state_path,
    storageState: options?.storage_state ?? undefined,
    // proto 默认值 false 表示没传
    sharedUserData: options?.shared_user_data || undefined,
    timezone: options?.timezone,
    proxyBypass: options?.proxy_bypass,
  }));

export const launchBrowserRequestSchema = z
  .object({
    session_id: z.string().regex(SESSION_ID_PATTERN, 'session_id 只能包含字母、数字、- 和 _'),
    // proto int64 → 字符串；"0" 表示没传
    user_id: wireNumber.optional(),
    options: launchOptionsWireSchema.optional(),
  })
  .transform((request) => ({
    sessionId: request.session_id,
    userId: request.user_id !== undefined && request.user_id > 0 ? request.user_id : undefined,
    options: request.options ?? {},
  }));

export type LaunchBrowserInput = z.infer<typeof launchBrowserRequestSchema>;

/** 校验并归一 LaunchBrowser 请求；失败时抛 ZodError */
export function parseLaunchBrowserRequest(request: unknown): LaunchBrowserInput {
  return launchBrowserRequestSchema.parse(request);
}

const sameSiteFileSchema = z
  .union([z.enum(['Strict', 'Lax', 'None']), z.literal('no_restriction')])
  .transform((value): 'Strict' | 'Lax' | 'None' => (value === 'no_restriction' ? 'None' : value));

/**
 * storageState 文件内容的 schema（storageStatePath 指向的文件，Puppeteer / Playwright 的导出格式）。
 * 多出来的字段（priority、sameParty、sourceScheme 等）按 Zod 默认行为丢掉。
 */
export const storageStateFileSchema = z.object({
  cookies: z
    .array(
      z.object({
        name: z.string().min(1).max(512),
        value: z.string().max(8192),
        domain: z.string().min(1).max(253),
        path: z.string().max(512),
        // Playwright 给会话 cookie 写的是 -1
        expires: z
          .number()
          .optional()
          .transform((expires) => (expires !== undefined && expires > 0 ? expires : undefined)),
        httpOnly: z.boolean().optional(),
        secure: z.boolean().optional(),
        sameSite: sameSiteFileSchema.optional(),
      })
    )
    .max(500)
    .optional(),
  origins: z.array(originWireSchema).max(100).optional(),
});

/**
 * storageStatePath 指的是 machine 上的文件：只允许落在 allowedRoots（数据目录、系统临时目录）之内，
 * 否则调用方就能借 machine 读任意路径下的 JSON 文件。
 * 返回解析后的绝对路径；越界返回 null。
 */
export function resolvePathInsideRoots(filePath: string, allowedRoots: readonly string[]): string | null {
  const resolved = path.resolve(filePath);
  const allowed = allowedRoots.some((root) => {
    const relative = path.relative(path.resolve(root), resolved);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
  return allowed ? resolved : null;
}
