import path from 'path';
import { z } from 'zod';
import { successResponseSchema, timestampSchema, paginatedResponseSchema } from './common.schema.js';
import { browserArgsSchema, createBrowserArgsSchema } from '@shared/validation/browser-args.js';
import { requestViewportSchema } from '@shared/validation/browser-options.js';
import { isValidTimezone } from '@shared/validation/timezone.js';

// IANA 时区名（如 Asia/Shanghai），用 Intl 校验，和浏览器的时区模拟取值一致
const timezoneSchema = z
  .string()
  .min(1)
  .refine(isValidTimezone, { message: '无效的时区（需为 IANA 时区名，如 Asia/Shanghai）' });

// Cookie 模式
const cookieSchema = z.object({
  name: z.string(),
  value: z.string(),
  domain: z.string(),
  path: z.string(),
  expires: z.number().optional(),
  httpOnly: z.boolean().optional(),
  secure: z.boolean().optional(),
  sameSite: z.enum(['Strict', 'Lax', 'None']).optional(),
});

// localStorage 项模式
const localStorageItemSchema = z.object({
  name: z.string(),
  value: z.string(),
});

// Origin 模式
const originSchema = z.object({
  origin: z.string(),
  localStorage: z.array(localStorageItemSchema),
});

// StorageState 模式
const storageStateSchema = z.object({
  cookies: z.array(cookieSchema).optional(),
  origins: z.array(originSchema).optional(),
});

// 会话选项模式
export const sessionOptionsSchema = z
  .object({
    userAgent: z.string().optional(),
    proxy: z.string().optional(),
    proxyBypass: z.string().optional(),
    cookies: z.record(z.string()).optional(),
    localStorage: z.record(z.string()).optional(),
    viewport: z
      .object({
        width: z.number(),
        height: z.number(),
      })
      .optional(),
    storageStatePath: z.string().optional(),
    storageState: storageStateSchema.optional(),
    sharedUserData: z.boolean().optional(),
    timezone: z.string().optional(),
    browserArgs: z.array(z.string()).optional(),
    // 是否允许使用云端浏览器（落库的 options 里带这个字段，读回来别丢）
    cloud: z.boolean().optional(),
  })
  .nullable();

// 创建会话请求的原始输入，路由层用它生成 JSON Schema。
// JSON Schema 只能表达输入形态（zod-to-json-schema 不表达 transform），所以别名 args 归一到 browserArgs
// 放在 controller 的 parse 里做（下面的 createSessionRequestSchema）。
// 顶层是 strict 的：传了这里没列的字段（拼错、或者接口还不支持的字段）直接 400，而不是悄悄丢掉。
// 嵌套对象（viewport / storageState）保持默认的宽松模式：Puppeteer / Playwright 导出的 storageState
// 里带着 priority、sameParty 这类我们用不到的字段，照样能直接传进来。
export const createSessionRequestInputSchema = z
  .object({
    userAgent: z.string().optional(),
    proxy: z.string().optional(),
    // 按站点代理分流：不走代理的地址列表（对应 Chromium 的 --proxy-bypass-list）
    proxyBypass: z.string().min(1).max(2048).optional(),
    cookies: z.record(z.string()).optional(),
    localStorage: z.record(z.string()).optional(),
    viewport: requestViewportSchema.optional(),
    // storageStatePath 是 machine 上的文件路径，只允许落在数据目录或系统临时目录内
    storageStatePath: z.string().min(1).max(1024).optional(),
    storageState: storageStateSchema.optional(),
    // 共享用户数据目录
    // 当 sharedUserData 为 true 时，所有会话共享同一个用户数据目录
    // 当 sharedUserData 为 false 或未设置时，每个会话有独立的用户数据目录
    // 用户数据目录只由 userId / sessionId 推导，不接受客户端指定路径（关闭会话时会对它做递归删除）
    sharedUserData: z.boolean().optional(),
    // 浏览器时区，作用于整个会话：主页和之后新开的页面
    timezone: timezoneSchema.optional(),
    // 追加到 Chromium 启动命令行的参数，只放行白名单内的开关（见 shared/validation/browser-args.ts）
    browserArgs: browserArgsSchema.optional(),
    // browserArgs 的别名。issue #65 之前就有调用方在发顶层 args（那时被静默丢弃）；
    // 顶层改成 strict 之后不收下它的话，这些调用方会从"参数没生效"变成直接 400
    // 别名 args 用独立实例：与 browserArgs 共用同一个实例会在 JSON Schema 里产生失效的相对 $ref（见 createBrowserArgsSchema）
    args: createBrowserArgsSchema().optional(),
    // 是否允许使用云端浏览器：true 只用云端 / false 只用本地 / 不传由账号的「允许云端」开关决定。
    // cloud: true 不能越过账号开关（花费厂商的额度和钱，由管理员决定哪个账号能用）
    cloud: z.boolean().optional(),
  })
  .strict();

// handler 里 parse 用：把别名 args 归一到 browserArgs
export const createSessionRequestSchema = createSessionRequestInputSchema.transform((body, ctx) => {
  const { args, browserArgs, ...rest } = body;
  if (args !== undefined && browserArgs !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['browserArgs'], message: 'args 和 browserArgs 只能传一个' });
    return z.NEVER;
  }
  const merged = browserArgs ?? args;
  return merged === undefined ? rest : { ...rest, browserArgs: merged };
});

// 会话基本信息模式
export const sessionBaseSchema = z.object({
  id: z.string(),
  status: z.string(),
  options: sessionOptionsSchema.optional(),
});

// 会话详细信息模式
export const sessionDetailSchema = sessionBaseSchema.extend({
  machine_id: z.string().nullable(),
  port: z.number().nullable(),
  start_time: timestampSchema,
  end_time: timestampSchema.nullable(),
  disconnected_at: timestampSchema.nullable(),
  duration: z.number(),
  credits_used: z.number(),
  screenshot_url: z.string().nullable(),
  last_activity: timestampSchema.nullable(),
  error_message: z.string().nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});

// 创建会话响应模式
export const createSessionResponseSchema = successResponseSchema(
  sessionBaseSchema.extend({
    created_at: timestampSchema,
    browserWSEndpoint: z.string(),
    directUrl: z.string(),
    viewerUrl: z.string().optional(),
    // 会话实际落在哪类机器：isCloud = 落在云端网关；cloudProvider 是 provider 名（本地会话为 null）
    isCloud: z.boolean(),
    cloudProvider: z.string().nullable(),
  })
);

// 会话详情响应模式
export const sessionDetailResponseSchema = successResponseSchema(sessionDetailSchema);

// 释放会话响应模式
export const releaseSessionResponseSchema = successResponseSchema(
  z.object({
    id: z.string(),
    status: z.string(),
    duration: z.number(),
  })
);

// 会话列表项模式
export const sessionListItemSchema = sessionDetailSchema.extend({
  user_id: z.number(),
});

// 获取用户会话响应模式
export const getUserSessionsResponseSchema = paginatedResponseSchema(sessionListItemSchema);

// 获取所有会话响应模式
export const getAllSessionsResponseSchema = paginatedResponseSchema(sessionListItemSchema);

// 获取会话响应模式
export const getSessionResponseSchema = successResponseSchema(sessionDetailSchema);

// 获取会话截图响应模式
export const getSessionScreenshotResponseSchema = successResponseSchema(
  z.object({
    screenshot_url: z.string(),
  })
);

export type SessionOptions = z.infer<typeof sessionOptionsSchema>;
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;
export type SessionBase = z.infer<typeof sessionBaseSchema>;
export type SessionDetail = z.infer<typeof sessionDetailSchema>;
export type CreateSessionResponse = z.infer<typeof createSessionResponseSchema>;
export type SessionListItem = z.infer<typeof sessionListItemSchema>;

/**
 * 注入接口收到的 machineFilePath 只允许两种形态（issue #106）：
 * - 工作目录内的相对路径 `data/temp/...`：machine 的 DATA_DIR 在工作目录内时返回的；
 * - 绝对路径：machine 的 DATA_DIR 配在工作目录之外时返回的。
 * 这里只做形态检查，目录范围的真正校验在 machine 侧（createInjectFileRequestSchema 只放行临时目录里的路径）。
 */
export function isInjectableMachineFilePath(machineFilePath: string): boolean {
  const normalizedPath = path.normalize(machineFilePath);
  // 带上分隔符再比前缀：`data/temp-evil/x` 这种同前缀的兄弟目录不算
  const isKnownForm = normalizedPath.startsWith(`data${path.sep}temp${path.sep}`) || path.isAbsolute(normalizedPath);
  return !normalizedPath.includes('..') && isKnownForm;
}

export const injectFileRequestSchema = z.object({
  machineFilePath: z.string().min(1),
  selector: z.string().min(1),
  frameSelector: z.string().optional(),
});

export const uploadUrlRequestSchema = z.object({
  url: z.string().url(),
  selector: z.string().min(1),
  frameSelector: z.string().optional(),
  filename: z.string().optional(),
  // 与 machine 侧 gRPC 入口的范围保持一致：在 REST 这一层就回 400，而不是到 machine 才被 INVALID_ARGUMENT 拒掉
  downloadTimeout: z
    .number()
    .int()
    .min(1000, 'downloadTimeout 范围 1000~600000 毫秒')
    .max(600000, 'downloadTimeout 范围 1000~600000 毫秒')
    .optional(),
});

// ---------------------------------------------------------------------------
// 会话列表查询（GET /api/sessions、GET /api/sessions/admin/all）
// ---------------------------------------------------------------------------

/** 可排序的字段，与 models/session/session-queries.model.ts 里的白名单一致 */
export const SESSION_SORT_FIELDS = [
  'id',
  'user_id',
  'machine_id',
  'status',
  'port',
  'duration',
  'credits_used',
  'start_time',
  'end_time',
  'created_at',
  'updated_at',
] as const;

export const sortOrderSchema = z.enum(['asc', 'desc']);

// 路由层用的原始输入：只约束类型，不做归一（带 transform 的 schema 进 zodToRequestSchema 会丢信息）
// 不声明 status：model 的 findByUserId / findAll 目前不按状态过滤，传了也不生效。
// 与其"校验通过但被静默忽略"让调用方误以为能过滤，不如不声明（行为与加校验之前一致：忽略）。
export const sessionListQueryInputSchema = z.object({
  page: z.string().optional(),
  limit: z.string().optional(),
  sort: z.string().optional(),
  order: z.string().optional(),
});

const clampPositiveInt =
  (fallback: number, max?: number) =>
  (val: string | undefined): string => {
    const num = parseInt(val ?? '', 10);
    // 原行为是兜底而不是报错：非法 / 越界的 page、limit 回落成默认值
    if (isNaN(num) || num < 1) return String(fallback);
    return String(max !== undefined ? Math.min(max, num) : num);
  };

/**
 * handler 里 parse 用。page/limit/sort/order 沿用 model 原来的兜底规则（不报错）：
 * - page 非法或 < 1 → 1；limit 非法或 < 1 → 10，上限 100
 * - sort 不在白名单 → created_at；order 大小写不敏感，不是 asc/desc → desc
 * 输出保持字符串，形状与 model 的 PaginationQuery 入参一致。
 */
export const sessionListQuerySchema = sessionListQueryInputSchema.extend({
  page: z.string().optional().transform(clampPositiveInt(1)),
  limit: z.string().optional().transform(clampPositiveInt(10, 100)),
  sort: z
    .string()
    .optional()
    .transform((val) =>
      (SESSION_SORT_FIELDS as readonly string[]).includes(val ?? '') ? (val as SessionSortField) : 'created_at'
    ),
  order: z
    .string()
    .optional()
    .transform((val) => {
      const lower = val?.toLowerCase() ?? '';
      return lower === 'asc' || lower === 'desc' ? lower : 'desc';
    }),
});

export type SessionSortField = (typeof SESSION_SORT_FIELDS)[number];
export type SessionListQueryInput = z.infer<typeof sessionListQueryInputSchema>;
/** 下发给 model 的查询参数 */
export type SessionListQuery = z.infer<typeof sessionListQuerySchema>;
