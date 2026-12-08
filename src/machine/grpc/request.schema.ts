import path from 'path';
import { z } from 'zod';
import { resolvePathInsideRoots } from './launch-request.schema.js';

/**
 * machine 侧 gRPC 入口的校验与归一（LaunchBrowser 以外的 handler + manager 流消息）。
 *
 * gRPC 端口本身没有鉴权，不能假设到达这里的请求都经过 manager。
 * proto 加载用了 `longs: String` + `defaults: true`，所以 int64 字段到这里是字符串，
 * 没传的字段带着默认值（'' / 0 / false / [] / null），下面统一归一成"没传就是 undefined"。
 */

/** 含 ASCII 控制字符（0x00~0x1f、0x7f）→ true。不用正则写是为了避开 no-control-regex */
function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100MB
const MAX_SELECTOR = 2048;
const MAX_FILENAME = 255;

/** session id 由 manager 生成（uuid）；它会被拼进文件路径，所以只允许安全字符 */
const sessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'session_id 只能包含字母、数字、- 和 _');

/** int64 字段：线上是字符串，测试里可能是数字，两种都收 */
const wireNumber = z.union([z.string(), z.number()]).transform((value, ctx) => {
  // 只认十进制字面量：Number('') / Number('0x10') / Number('1e3') 都能解析成功，但不是 proto 会给的写法
  const num = typeof value === 'number' ? value : /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(num)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '不是合法的数字' });
    return z.NEVER;
  }
  return num;
});

/** proto 默认值 '' 表示没传 */
const optionalText = (max = MAX_SELECTOR) =>
  z
    .string()
    .max(max)
    .transform((value) => (value === '' ? undefined : value))
    .optional();

/**
 * 文件名：先取 basename（挡掉 ../ 和绝对路径），再要求不含路径分隔符 / 控制字符。
 * 空串是 proto 默认值，表示没传（DownloadAndInjectFile 里会回落到服务端生成的名字）。
 */
const wireFilename = z
  .string()
  .max(MAX_FILENAME * 2)
  .transform((value) => path.basename(value))
  .pipe(
    z
      .string()
      .max(MAX_FILENAME, `filename 最长 ${MAX_FILENAME} 个字符`)
      .refine((value) => !/[\\/]/.test(value) && !hasControlChars(value), 'filename 不能包含路径分隔符或控制字符')
  );

/** 只放行 http(s)：下载地址会被 machine 主动请求 */
const httpUrlSchema = z
  .string()
  .min(1, 'url 不能为空')
  .max(2048, 'url 最长 2048 个字符')
  .refine((value) => {
    if (!/^https?:\/\//i.test(value)) return false;
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'url 必须是 http(s) 地址');

export const closeBrowserRequestSchema = z.object({
  session_id: sessionIdSchema,
});

export const transferFileRequestSchema = z.object({
  session_id: sessionIdSchema,
  filename: wireFilename,
  data: z
    .instanceof(Uint8Array, { message: 'data 必须是二进制数据' })
    .refine((data) => data.length <= MAX_UPLOAD_BYTES, `文件大小超过限制 (${MAX_UPLOAD_BYTES} 字节)`)
    // 统一成 Buffer，后面 fileService 和响应里的 length 计算都用它
    .transform((data) => (Buffer.isBuffer(data) ? data : Buffer.from(data))),
});

export type TransferFileInput = z.infer<typeof transferFileRequestSchema>;

/**
 * 提前回收空闲会话（#100）：manager 发起，但 gRPC 端口本身没有鉴权，阈值和数量都要卡在合理范围，
 * 不能让一个请求把刚停顿几秒的会话全部关掉（机器端另有 SESSION_IDLE_RECLAIM_MIN_MS 下限兜底）。
 */
export const reclaimIdleSessionsRequestSchema = z.object({
  // int64 → 字符串数字；没传时线上是 "0"。范围 1 秒 ~ 24 小时
  min_idle_ms: wireNumber.pipe(
    z
      .number()
      .int('min_idle_ms 必须是整数')
      .min(1000, 'min_idle_ms 范围 1000~86400000 毫秒')
      .max(86_400_000, 'min_idle_ms 范围 1000~86400000 毫秒')
  ),
  max_count: z.number().int('max_count 必须是整数').min(1, 'max_count 范围 1~100').max(100, 'max_count 范围 1~100'),
});

export type ReclaimIdleSessionsInput = z.infer<typeof reclaimIdleSessionsRequestSchema>;

/**
 * 清理用户数据（B-09）：manager 下发，但 gRPC 端口本身没有鉴权。
 * user_ids 会被拼进递归删除的路径：只允许十进制正整数（路径穿越字符串在这里就被拒掉），
 * 服务层还会再做一次「必须在用户数据根目录之内」的兜底。
 */
export const cleanupUserDataRequestSchema = z.object({
  // int64 → 字符串数字；缺省（空数组）= 所有用户
  user_ids: z.array(wireNumber.pipe(z.number().int('user_ids 必须是整数').positive('user_ids 必须是正整数'))),
  type: z.enum(['sessions', 'shared', 'all']),
  // int64 → 字符串数字；"0"（缺省）= 不过滤，删全部共享目录
  older_than_days: wireNumber.pipe(
    z
      .number()
      .int('older_than_days 必须是整数')
      .min(0, 'older_than_days 范围 0~3650 天')
      .max(3650, 'older_than_days 范围 0~3650 天')
  ),
});

export type CleanupUserDataInput = z.infer<typeof cleanupUserDataRequestSchema>;

export const downloadAndInjectFileRequestSchema = z.object({
  session_id: sessionIdSchema,
  url: httpUrlSchema,
  selector: z.string().max(MAX_SELECTOR, `selector 最长 ${MAX_SELECTOR} 个字符`),
  frame_selector: optionalText(),
  filename: wireFilename.transform((value) => (value === '' ? undefined : value)),
  // proto int64 → 字符串；"0" 表示没传，交给 fileService 的默认超时
  download_timeout: wireNumber.pipe(
    z
      .number()
      .int('download_timeout 必须是整数')
      .refine((value) => value === 0 || (value >= 1000 && value <= 600000), 'download_timeout 范围 1000~600000 毫秒')
  ),
});

export type DownloadAndInjectFileInput = z.infer<typeof downloadAndInjectFileRequestSchema>;

/**
 * 注入 machine 上已有的文件：路径必须落在 allowedRoots（数据目录 / 系统临时目录）之内，
 * 否则调用方就能借 machine 读任意路径下的文件。
 */
export function createInjectFileRequestSchema(allowedRoots: readonly string[]) {
  return z.object({
    session_id: sessionIdSchema,
    machine_file_path: z
      .string()
      .min(1, 'machine_file_path 不能为空')
      .max(1024, 'machine_file_path 最长 1024 个字符')
      .refine((value) => !hasControlChars(value), 'machine_file_path 不能包含控制字符')
      .transform((value, ctx) => {
        const resolved = resolvePathInsideRoots(value, allowedRoots);
        if (resolved === null) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'machine_file_path 超出允许的目录范围' });
          return z.NEVER;
        }
        return resolved;
      }),
    selector: z.string().max(MAX_SELECTOR, `selector 最长 ${MAX_SELECTOR} 个字符`),
    frame_selector: optionalText(),
  });
}

export type InjectFileInput = z.infer<ReturnType<typeof createInjectFileRequestSchema>>;

// ---------------------------------------------------------------------------
// manager → machine 的流消息
// ---------------------------------------------------------------------------

/** proto 默认值：oneof 里没被选中的子消息是 null */
const subMessage = <T extends z.ZodRawShape>(shape: T) => z.object(shape).nullable().optional();

/**
 * manager 发来的消息。
 * proto 里 ManagerMessage 的 oneof 有四项：heartbeat_request / close_browser / restart / request_screenshot。
 * shutdown / error 是 TS 类型里留着、但线上传不过来的分支（machine 收到的是空对象，走不到这里）——
 * 这里照样校验形状，方便单元测试和本地直连时也能挡住脏数据。
 */
export const managerMessageSchema = z.object({
  // int64 → 字符串数字（proto 默认值 "0" 也算合法）
  heartbeat_request: subMessage({ timestamp: wireNumber }),
  close_browser: subMessage({ session_id: sessionIdSchema }),
  restart: subMessage({ timestamp: wireNumber }),
  shutdown: subMessage({ permanent: z.boolean().optional() }),
  request_screenshot: subMessage({ session_id: sessionIdSchema }),
  error: subMessage({ message: z.string().optional() }),
});

export type ManagerMessageInput = z.infer<typeof managerMessageSchema>;
