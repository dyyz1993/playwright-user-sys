import { isIP } from 'net';
import { z } from 'zod';
import { SessionStatus } from '@shared/types/index.js';
import { launchBrowserRequestSchema } from '@machine/grpc/launch-request.schema.js';

/**
 * LaunchBrowser 的整个 request 过 machine 侧同一个 schema（校验 + 归一），两边对"合法"的判断一致。
 * manager 这里只用 safeParse 判断合不合法，转发时仍然把原始 request 交给 connectionManager，不改转发语义。
 */
export { launchBrowserRequestSchema };

/**
 * manager 侧 gRPC 入口（ unary handler + Connect 流）的入参校验。
 *
 * gRPC 端口本身没有鉴权，不能假设到达这里的请求都来自可信的 machine：所有字段按线上的真实类型校验。
 * proto 加载用了 `longs: String` + `defaults: true`，所以 int64 字段到这里是字符串，
 * 没传的字段带着默认值（'' / 0 / false / [] / null）。
 */

/** 机器标识：注册时来的字符串（uuid 或安全字符），会出现在日志和连接映射的 key 里 */
const MACHINE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** session id 由 manager 生成（uuid） */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const machineIdSchema = z.string().regex(MACHINE_ID_PATTERN, 'machine_id 只能包含字母、数字、- 和 _（1~64 位）');
export const sessionIdSchema = z
  .string()
  .regex(SESSION_ID_PATTERN, 'session_id 只能包含字母、数字、- 和 _（1~128 位）');

/** 线上可能是字符串（int64）也可能是数字，统一成有限数字 */
const wireNumber = z.union([z.string(), z.number()]).transform((value, ctx) => {
  // 只认十进制字面量：Number('') / Number('0x10') / Number('1e3') 都能解析成功，但不是 proto 会给的写法
  const num = typeof value === 'number' ? value : /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(num)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '不是合法的数字' });
    return z.NEVER;
  }
  return num;
});

const wirePort = wireNumber.pipe(
  z.number().int('端口必须是整数').min(1, '端口范围 1~65535').max(65535, '端口范围 1~65535')
);

/** IPv4 / IPv6 字面量，或者主机名（含点分域名） */
const hostSchema = z
  .string()
  .min(1, 'ip_address 不能为空')
  .max(253)
  .refine((value) => isIP(value) !== 0 || /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(value), {
    message: 'ip_address 必须是 IPv4 / IPv6 地址或主机名',
  });

/** 远程浏览器后端自报的一个 provider（云端网关注册时带来） */
export const remoteProviderInfoSchema = z.object({
  name: z.string().min(1, 'provider name 不能为空').max(64, 'provider name 最长 64 个字符'),
  kind: z.string().min(1, 'provider kind 不能为空').max(64, 'provider kind 最长 64 个字符'),
  max_concurrent: wireNumber.pipe(
    z
      .number()
      .int('max_concurrent 必须是整数')
      .min(0, 'max_concurrent 不能为负数')
      .max(100000, 'max_concurrent 超出合理范围')
  ),
});

/** RegisterRequest.remote_backend：optional 消息字段。旧机器端不带（undefined / null），带了就校验内容 */
export const remoteBackendSchema = z.object({
  providers: z.array(remoteProviderInfoSchema).max(100, 'providers 最多 100 个'),
});

export const registerRequestSchema = z.object({
  machine_id: machineIdSchema,
  name: z.string().max(255, 'name 最长 255 个字符'),
  ip_address: hostSchema,
  grpc_port: wirePort,
  proxy_port: wirePort,
  max_sessions: wireNumber.pipe(
    z.number().int('max_sessions 必须是整数').min(1, 'max_sessions 范围 1~1000').max(1000, 'max_sessions 范围 1~1000')
  ),
  remote_backend: remoteBackendSchema.nullable().optional(),
  // 健康检查端口自报（截图回源用）：proto3 int32 缺省在线上是 0（旧机器端不报）＝「没报」，归一成 undefined
  health_port: wireNumber
    .pipe(
      z.number().int('health_port 必须是整数').min(0, 'health_port 不能为负数').max(65535, 'health_port 超出合理范围')
    )
    .transform((value) => (value > 0 ? value : undefined))
    .optional(),
});

/** Connect 流首条消息：只需要 machine_id */
export const connectFirstMessageSchema = z.object({
  machine_id: machineIdSchema,
});

export const closeBrowserRequestSchema = z.object({
  session_id: sessionIdSchema,
});

export const machineStatusRequestSchema = z.object({
  machine_id: machineIdSchema,
});

// ---------------------------------------------------------------------------
// machine → manager 的流消息（Connect 的 client streaming 方向）
// ---------------------------------------------------------------------------

/** 指标类字段：有限、非负。上限给宽的，只为挡住 NaN / Infinity / 明显乱传的值 */
const metricSchema = z.number().finite().min(0).max(1e6);

export const heartbeatSchema = z.object({
  // int64 → 字符串数字；manager 不用它做计算，只要求是数字（proto 默认值 "0" 也算合法）
  timestamp: wireNumber,
  cpu_usage: metricSchema,
  memory_usage: metricSchema,
  // proto 默认值 0 表示没传
  disk_usage: metricSchema.optional(),
  // 会写进机器表的 instance_count，必须是整数
  active_sessions: metricSchema.int(),
  // 机器上存活的会话 id 列表（对账用）；旧版本机器端不发送
  active_session_ids: z.array(sessionIdSchema).optional(),
  // 与 active_session_ids 同序的会话最后活动时间（Unix 毫秒）；旧版本机器端不发送
  session_last_activity_ms: z
    .array(wireNumber.pipe(z.number().int().min(0, 'session_last_activity_ms 不能为负数')))
    .optional(),
  // 宿主机全局 CPU（只用来降权）；旧机器端不发送，proto 默认值 0
  host_cpu_usage: metricSchema.optional(),
});

/** http(s) 绝对地址或以 / 开头的相对路径（machine 现在上报的是 /screenshots/xxx：本地会话 .jpeg，云端会话 .webp） */
const screenshotUrlSchema = z
  .string()
  .max(1024, 'screenshot_url 最长 1024 个字符')
  .refine((value) => /^https?:\/\/\S+$/i.test(value) || /^\/(?![\\/])[^\\\s]*$/.test(value), {
    message: 'screenshot_url 必须是 http(s) 地址或以 / 开头的相对路径',
  });

export const sessionScreenshotSchema = z.object({
  session_id: sessionIdSchema,
  screenshot_url: screenshotUrlSchema,
});

/** 机器端截图失败回报（session_screenshot_failed）：不带原因，管理端收到后唤醒等新截图的请求 */
export const sessionScreenshotFailedSchema = z.object({
  session_id: sessionIdSchema,
});

/**
 * machine 会上报、handler 认识的状态：
 * - switch 实际处理的五个：connected / disconnected / active / closed / error
 *   （注意 'active' 和 'closed' 都不在 SessionStatus 枚举里）
 * - SessionStatus 枚举的其余值（created / expired / completed）：handler 的 switch 不处理，等于 no-op
 * 不在这个表里的状态（大小写不对、拼错、乱传）直接拦掉，不让它进计费逻辑。
 */
const HANDLED_SESSION_STATUSES = ['connected', 'disconnected', 'active', 'closed', 'error'] as const;
const SESSION_STATUS_VALUES: readonly string[] = [
  ...new Set([...HANDLED_SESSION_STATUSES, ...Object.values(SessionStatus)]),
];

/** status 不认识的值不进 switch（否则会被当成 no-op 悄悄吞掉） */
const sessionStatusSchema = z
  .string()
  .refine(
    (value) => SESSION_STATUS_VALUES.includes(value),
    `未知的会话状态（可选: ${SESSION_STATUS_VALUES.join(' / ')}）`
  );

/** duration 直接进计费：有限非负整数；上限 ~31 年，只为挡住离谱值 */
const durationSchema = wireNumber.pipe(
  z.number().int('duration 必须是整数').min(0, 'duration 不能为负数').max(1e9, 'duration 超出合理范围')
);

/**
 * 机器端关闭会话的原因（idle_timeout / resource_pressure，见 src/shared/types/grpc.ts 的 SessionCloseReason）。
 * 这里故意不限定枚举：将来机器端新增原因时，老管理端最多按普通关闭结算，不能因为不认识就把整条消息丢掉
 * （丢掉的话会话要等对账 / 巡检才结算，期间一直计费）。只挡超长和控制字符，原因是会进日志和 error_message 的。
 */
const sessionCloseReasonSchema = z
  .string()
  .max(64, 'reason 最长 64 个字符')
  .refine((value) => !/\p{Cc}/u.test(value), 'reason 不能包含控制字符');

export const sessionStatusUpdateSchema = z.object({
  session_id: sessionIdSchema,
  status: sessionStatusSchema,
  error: z.string().max(2048).optional(),
  duration: durationSchema,
  // proto 默认值 '' 表示没传
  reason: sessionCloseReasonSchema.optional(),
});

/** 整条流消息（带 machine_id），给"消息级"校验 / 测试用 */
export const heartbeatMessageSchema = z.object({ machine_id: machineIdSchema, heartbeat: heartbeatSchema.nullable() });
export const sessionScreenshotMessageSchema = z.object({
  machine_id: machineIdSchema,
  session_screenshot: sessionScreenshotSchema.nullable(),
});
export const sessionScreenshotFailedMessageSchema = z.object({
  machine_id: machineIdSchema,
  session_screenshot_failed: sessionScreenshotFailedSchema.nullable(),
});
export const sessionStatusMessageSchema = z.object({
  machine_id: machineIdSchema,
  session_status: sessionStatusUpdateSchema.nullable(),
});

/** 把 ZodError 的 issue 拼成一句话，给 gRPC 错误信息 / 日志用 */
export function describeZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.join('.');
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join(', ');
}
