import { config } from 'dotenv';
import { z } from 'zod';
import path from 'path';
import { fileURLToPath } from 'url';

config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../');

type EnvSource = Record<string, string | undefined>;

// ============================================================
// schema 积木：类型 + 范围在 schema 层面定死，导出的 env 直接是 number
// ============================================================

/** 空字符串当作未设置：`.env` 里写 `X=` 以前靠 `|| default` 落到默认值，这个行为保持不变 */
const unsetIfBlank = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value), schema);

/** 端口号：1..65535 的整数 */
const portSchema = z.coerce.number().int().min(1).max(65535);
/** 超时 / 间隔：正整数（单位由各变量自己注明） */
const positiveIntSchema = z.coerce.number().int().positive();
/** 连接池大小等：非负整数 */
const nonNegativeIntSchema = z.coerce.number().int().nonnegative();

/** pino 认的 level（大小写不敏感，这里统一转小写）；silent 是 pino 的关日志开关，线上可能用到 */
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

/** HTTPS / DEMO_ENABLED 这类布尔开关，历史上只认字面量 'true' / 'false' */
const booleanEnvSchema = z.enum(['true', 'false']);

export const JWT_SECRET_MIN_LENGTH = 32;
const JWT_SECRET_TOO_SHORT_MESSAGE = 'JWT_SECRET must be at least 32 characters in production environment';

export const envObjectSchema = z.object({
  // ============================================================
  // 数据库配置 (Database)
  // ============================================================
  /** 数据库类型, 可选 'sqlite' | 'mysql', 默认 sqlite */
  DB_TYPE: z.enum(['sqlite', 'mysql']).default('sqlite'),
  /** 数据库名称, 默认 'playwright_user_sys' */
  DB_NAME: z.string().default('playwright_user_sys'),
  /** SQLite 数据库文件路径, 仅 DB_TYPE=sqlite 时生效（config/database.ts 使用） */
  DB_PATH: z.string().optional(),
  /** SQLite 驱动选择, 可选 'better-sqlite3' | 'node-sqlite', 默认 better-sqlite3 */
  DB_DRIVER: unsetIfBlank(z.enum(['better-sqlite3', 'node-sqlite']).default('better-sqlite3')),
  /** SQLite 数据库文件路径, 仅 DB_TYPE=sqlite 时生效（config/index.ts 使用；与 DB_PATH 管同一件事，历史遗留） */
  DB_FILENAME: unsetIfBlank(z.string().min(1).default('./data/playwright-user-sys.sqlite')),
  /** MySQL 主机地址, 仅 DB_TYPE=mysql 时必填 */
  DB_HOST: z.string().optional(),
  /** MySQL 端口号, 默认 3306 */
  DB_PORT: unsetIfBlank(portSchema.default(3306)),
  /** MySQL 用户名 */
  DB_USER: z.string().optional(),
  /** MySQL 密码 */
  DB_PASSWORD: z.string().optional(),
  /** MySQL 连接池最小连接数, 默认 2 */
  DB_POOL_MIN: unsetIfBlank(nonNegativeIntSchema.default(2)),
  /** MySQL 连接池最大连接数, 默认 10 */
  DB_POOL_MAX: unsetIfBlank(nonNegativeIntSchema.default(10)),
  /** 进程时区, 只影响 MySQL 连接的 timezone 参数 */
  TZ: unsetIfBlank(z.string().min(1).optional()),

  // ============================================================
  // JWT / 认证配置 (Auth)
  // ============================================================
  /** JWT 签名密钥, 生产环境必填且至少 32 位 */
  JWT_SECRET: z.string().optional(),
  /** JWT 过期时间, 支持/ms/lib格式如 '1d'/'24h'/'3600s', 默认 '1d' */
  JWT_EXPIRES_IN: z.string().default('1d'),
  /** 管理员初始用户名, 默认 'admin' */
  ADMIN_USERNAME: z.string().default('admin'),
  /** 管理员初始密码, 最少 8 位字符 */
  ADMIN_PASSWORD: z.string().min(8, 'ADMIN_PASSWORD must be set and at least 8 characters'),

  // ============================================================
  // 会话 / WebSocket 配置 (Session)
  // ============================================================
  /** 浏览器实例超时时间(毫秒), 默认 60000 (60s) */
  INSTANCE_TIMEOUT: unsetIfBlank(positiveIntSchema.default(60000)),
  /** 会话空闲超时(秒), 默认 60；注意 machine 侧同名变量单位是毫秒 */
  SESSION_TIMEOUT: unsetIfBlank(positiveIntSchema.default(60)),
  /** 会话创建后等待客户端接入的超时时间(毫秒), 默认 300000 (5min), 0 表示关闭过期 */
  SESSION_CONNECT_TIMEOUT_MS: unsetIfBlank(nonNegativeIntSchema.default(300000)),
  /**
   * 客户端断开后的保活期（毫秒），和机器端同名变量、配同一个值。管理端只在判断「disconnected 的会话
   * 是否已经过了保活期」时读它（issue #108）；不配的话管理端一律把重连转发给机器端去判。
   */
  DISCONNECTION_TIMEOUT: unsetIfBlank(positiveIntSchema.optional()),

  // ============================================================
  // API / 服务器配置 (Server)
  // ============================================================
  /** HTTP 服务监听端口, 默认 3000 */
  PORT: unsetIfBlank(portSchema.default(3000)),
  /** HTTP 服务监听主机, 默认 'localhost' */
  HOST: z.string().default('localhost'),
  /** 运行环境, 可选 'development' | 'production' | 'test' */
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  /** 公共访问的 Manager URL, 用于统一流量入口, 例: 'manager.example.com:3000' */
  PUBLIC_MANAGER_URL: z.string().optional(),
  /** 前端 URL, 用于构建 viewer 页面链接 */
  VITE_FRONTEND_URL: z.string().optional(),
  /** 每用户最大同时活跃会话数, 默认 20 */
  MAX_SESSIONS_PER_USER: unsetIfBlank(positiveIntSchema.default(20)),

  // ============================================================
  // 限流与新后台托管 (Rate Limit / Admin UI)
  // ============================================================
  /**
   * 全局限流上限（次/分钟/IP），默认 100。只登记原始字符串：非法值不阻止启动，
   * 由 src/config/rate-limit.ts 的 resolveRateLimitMax 回落到默认值并打警告（端到端环境设 10000）
   */
  RATE_LIMIT_MAX: unsetIfBlank(z.string().optional()),
  /** 登录接口的路由级限流上限（次/分钟/IP），默认 5；读法同 RATE_LIMIT_MAX（四个登录路由使用） */
  RATE_LIMIT_LOGIN_MAX: unsetIfBlank(z.string().optional()),
  /**
   * 新后台前端（admin-ui 产物）的路由前缀：以 / 开头、以 / 结尾。
   * 切换（F-13）后默认 /admin/；旧前缀 /console/* 以 308 跳到 /admin/*（src/routes/index.ts）
   */
  ADMIN_UI_BASE_PATH: unsetIfBlank(
    z
      .string()
      .regex(/^\/[^?#]*\/$/, 'ADMIN_UI_BASE_PATH 必须是形如 /admin/ 的路径前缀')
      .default('/admin/')
  ),

  // ============================================================
  // Webhook 投递配置
  // ============================================================
  /** webhook 投递轮询间隔(毫秒), 默认 5000；0 表示关闭投递器（事件只入库不发送） */
  WEBHOOK_DELIVERY_INTERVAL_MS: unsetIfBlank(nonNegativeIntSchema.default(5000)),
  /** 单个 webhook 事件最多尝试次数, 默认 5；每次失败后按 30s / 2min / 10min / 1h 退避 */
  WEBHOOK_MAX_DELIVERY_ATTEMPTS: unsetIfBlank(positiveIntSchema.default(5)),
  /** 只投递创建不超过这个时长的事件(毫秒), 默认 3600000 (1h)；0 表示不限年龄、补发所有积压 */
  WEBHOOK_MAX_EVENT_AGE_MS: unsetIfBlank(nonNegativeIntSchema.default(3600000)),

  // ============================================================
  // 日志配置 (Logging)
  // ============================================================
  /** 日志级别, 默认 'info'；取值见 LOG_LEVELS（大小写不敏感） */
  LOG_LEVEL: z.preprocess(
    (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase() : undefined),
    z.enum(LOG_LEVELS).default('info')
  ),

  // ============================================================
  // Demo 体验功能配置
  // ============================================================
  /** 同时存在的 demo 会话上限, 默认 20 */
  DEMO_MAX_SESSIONS: unsetIfBlank(positiveIntSchema.max(100000).default(20)),
  /** demo 会话空闲超时(秒), 默认 300；注意 demo 会话另有 30 分钟的绝对超时 */
  DEMO_IDLE_TIMEOUT: unsetIfBlank(positiveIntSchema.max(31536000).default(300)),

  // ============================================================
  // 端到端测试配置 (E2E)
  // ============================================================
  /** ENABLE_E2E_TEST_ROUTES=true：生产模式下仍注册 /api/admin/test/* 造数接口（仅端到端环境使用，见 routes/admin-api/test.routes.ts，注册时读取） */
  ENABLE_E2E_TEST_ROUTES: unsetIfBlank(booleanEnvSchema.optional()),

  // ============================================================
  // 浏览器 / 机器配置 (Browser/Machine)
  // ============================================================
  /** gRPC 服务端口, Manager 与 Machine 通信使用, 默认 50051 */
  GRPC_PORT: unsetIfBlank(portSchema.default(50051)),
  /** WebSocket 代理端口, 浏览器流量代理使用, 默认 8081（machine 侧同名变量默认 8082） */
  PROXY_PORT: unsetIfBlank(portSchema.default(8081)),
  /** 机器健康监控轮询间隔(毫秒), 默认 30000 (30s) */
  MACHINE_MONITOR_INTERVAL: unsetIfBlank(positiveIntSchema.default(30000)),
  /** 公共访问的机器端点, 覆盖机器实际 IP, 例: 'example.com:8082' */
  PUBLIC_MACHINE_ENDPOINT: z.string().optional(),
  /** 机器 CPU 使用率过载阈值(%), 分配会话时超过的机器会被优先避开, 默认 85 */
  MACHINE_CPU_OVERLOAD_THRESHOLD: unsetIfBlank(z.coerce.number().min(0).max(100).default(85)),
  /** 机器内存压力过载阈值(%), 分配会话时超过的机器会被优先避开, 默认 90 */
  MACHINE_MEMORY_OVERLOAD_THRESHOLD: unsetIfBlank(z.coerce.number().min(0).max(100).default(90)),
  /** 所有候选机器的 CPU / 内存都超过阈值时：'true' 拒绝新会话（回 503），'false' 回退为按实例数分配（2026-12 之前的旧行为）。默认 'true' */
  MACHINE_REJECT_WHEN_OVERLOADED: unsetIfBlank(booleanEnvSchema.default('true')),
  /** 资源紧张时提前回收空闲会话：并发槽全满时先回收 1 个空闲会话再放行；机器持续过载时每条心跳回收 1 个。'false' 完全不做。默认 'true' */
  MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: unsetIfBlank(booleanEnvSchema.default('true')),
  /**
   * 会话亲和（feat/session-affinity）：sharedUserData / storageStatePath 的会话优先回到
   * 登录态所在的那台机器（目标机器不可用时回退按负载分配，亲和绝不绕过熔断 / 过载保护）。
   * 'false' 完全关闭（原行为）。默认 'true'
   */
  SESSION_AFFINITY: unsetIfBlank(booleanEnvSchema.default('true')),
  /** 提前回收要求的空闲时长(毫秒)：客户端连续这么久没有任何数据消息的会话才算候选，默认 300000 (5min)。机器端另有下限，实际取两者较大值 */
  SESSION_IDLE_RECLAIM_MIN_MS: unsetIfBlank(positiveIntSchema.default(300000)),
  /**
   * 定时闲置回收（忘记 release 的会话兜底）：'false' 完全关闭。默认 'true'。
   * 与按需触发（并发槽满 / 过载心跳）互补：闲置浏览器不耗 CPU，纯堆积够不着那些触发条件
   */
  IDLE_RECLAIM_SWEEP_ENABLED: unsetIfBlank(booleanEnvSchema.default('true')),
  /** 定时闲置回收的扫描间隔(毫秒)，默认 60000 (1min) */
  IDLE_RECLAIM_SWEEP_INTERVAL_MS: unsetIfBlank(positiveIntSchema.default(60000)),
  /** 定时闲置回收的空闲阈值(毫秒)：连接着但连续这么久没有任何客户端消息的会话会被回收，默认 1200000 (20min)。机器端另有下限，实际取两者较大值 */
  IDLE_RECLAIM_SWEEP_MIN_MS: unsetIfBlank(positiveIntSchema.default(1200000)),
  /** 同一台机器连续启动浏览器失败多少次后熔断(暂停分配), 0 表示不熔断, 默认 1 */
  MACHINE_BREAKER_FAILURE_THRESHOLD: unsetIfBlank(nonNegativeIntSchema.default(1)),
  /** 首次熔断的冷却时长(毫秒), 冷却期内再失败则翻倍, 0 表示不熔断, 默认 60000 */
  MACHINE_BREAKER_COOLDOWN_MS: unsetIfBlank(nonNegativeIntSchema.default(60000)),
  /** 熔断冷却时长上限(毫秒), 默认 600000 */
  MACHINE_BREAKER_MAX_COOLDOWN_MS: unsetIfBlank(nonNegativeIntSchema.default(600000)),
  /** gRPC 服务端共享密钥, 可选；设置后 manager / machine 的 gRPC 端口要求调用方在元数据 x-grpc-auth 里带同一个值 */
  GRPC_AUTH_SECRET: unsetIfBlank(z.string().min(1).optional()),
});

export const envSchema = envObjectSchema.superRefine((data, ctx) => {
  if (data.NODE_ENV === 'production' && !data.JWT_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'JWT_SECRET is required in production environment',
      path: ['JWT_SECRET'],
    });
  } else if (data.NODE_ENV === 'production' && (data.JWT_SECRET?.length ?? 0) < JWT_SECRET_MIN_LENGTH) {
    // 开发 / 测试环境历史上允许短 secret（dev 兜底值本身就不足 32 位），只在生产卡长度
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: JWT_SECRET_TOO_SHORT_MESSAGE,
      path: ['JWT_SECRET'],
    });
  }

  if (data.DB_POOL_MIN > data.DB_POOL_MAX) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'DB_POOL_MIN must be less than or equal to DB_POOL_MAX',
      path: ['DB_POOL_MAX'],
    });
  }
});

export type Env = z.infer<typeof envSchema>;

/** 把校验失败整理成 `PATH: message` 列表，启动日志里一眼能看到是哪个变量写错 */
export function formatEnvError(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');
}

export function parseEnv(source: EnvSource): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`环境变量验证失败: ${formatEnvError(parsed.error)}`);
  }
  return parsed.data;
}

const _env = (() => {
  try {
    return parseEnv(process.env);
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : error);
    throw error;
  }
})();

export const env = {
  ..._env,
  ROOT_DIR: rootDir,
  IS_DEV: _env.NODE_ENV === 'development',
  IS_PROD: _env.NODE_ENV === 'production',
  IS_TEST: _env.NODE_ENV === 'test',
};

export default env;

// ============================================================
// 调用时才读取的变量
// 插件注册 / 请求处理阶段才用到，且测试会在模块 import 之后再设置这些变量，
// 所以不能在 import 时定死；每次调用读 process.env 并过 schema。
// ============================================================

/** CORS_ORIGINS：逗号分隔的来源列表，空项丢弃 */
const corsOriginsSchema = z.preprocess(
  (value: unknown) =>
    // 空字符串按未设置处理（以前 `process.env.CORS_ORIGINS ? ... : default` 的行为）
    typeof value !== 'string' || value.trim() === ''
      ? undefined
      : value
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item !== ''),
  z.array(z.string().min(1)).optional()
);

const DEFAULT_DEV_CORS_ORIGINS = ['http://localhost:3000', 'http://localhost:5173'];

/**
 * 允许的 CORS 来源。未设置时：生产环境为空列表（不放行任何来源），其它环境为本地开发地址。
 * nodeEnv 之所以做成参数，是因为测试会在运行时切换它，不能用 import 时的快照。
 */
export function getCorsOrigins(nodeEnv: string | undefined = process.env.NODE_ENV): string[] {
  const parsed = corsOriginsSchema.safeParse(process.env.CORS_ORIGINS);
  if (!parsed.success) {
    // 历史行为：无法解析的值不阻止启动，按未设置处理
    console.warn(`[env] CORS_ORIGINS 取值无效，按未设置处理: ${formatEnvError(parsed.error)}`);
    return getDefaultCorsOrigins(nodeEnv);
  }
  return parsed.data ?? getDefaultCorsOrigins(nodeEnv);
}

function getDefaultCorsOrigins(nodeEnv: string | undefined): string[] {
  return nodeEnv === 'production' ? [] : [...DEFAULT_DEV_CORS_ORIGINS];
}

/** HTTPS=true：只在生产环境生效（由调用方结合 NODE_ENV 判断） */
export function isHttpsEnabled(): boolean {
  return readBooleanEnv('HTTPS').value === 'true';
}

/** DEMO_ENABLED=false 关闭 demo 体验；未设置或其它取值均为开启（历史行为） */
export function isDemoEnabled(): boolean {
  return readBooleanEnv('DEMO_ENABLED').value !== 'false';
}

/** WEBHOOK_ALLOW_PRIVATE_NETWORKS=true：允许 webhook 发往内网 / 回环 / 云元数据地址（默认拦截，防 SSRF） */
export function isWebhookPrivateNetworkAllowed(): boolean {
  return readBooleanEnv('WEBHOOK_ALLOW_PRIVATE_NETWORKS').value === 'true';
}

/** LOG_LEVEL：调用时读取，非法取值直接抛错（以前是 pino 创建 logger 时抛，现在提前到读配置时） */
export function resolveLogLevel(): string {
  const parsed = envObjectSchema.shape.LOG_LEVEL.safeParse(process.env.LOG_LEVEL);
  if (!parsed.success) {
    // 单字段 schema 的 issue 没有 path，手动带上变量名
    throw new Error(`环境变量验证失败: LOG_LEVEL: ${formatEnvError(parsed.error).replace(/^\(root\): ?, ?/, '')}`);
  }
  return parsed.data;
}

/**
 * GRPC_AUTH_SECRET：调用时读取（gRPC 客户端每次出站调用、gRPC 服务端启动时取值），
 * 未配置或为空串返回 undefined。
 */
export function getGrpcAuthSecret(): string | undefined {
  const parsed = envObjectSchema.shape.GRPC_AUTH_SECRET.safeParse(process.env.GRPC_AUTH_SECRET);
  // 取值非法（只会是纯空白串）时不阻止运行，按未配置处理
  if (!parsed.success) {
    console.warn(`[env] GRPC_AUTH_SECRET 取值无效，按未设置处理: ${formatEnvError(parsed.error)}`);
    return undefined;
  }
  return parsed.data;
}

/**
 * DISCONNECTION_TIMEOUT（保活期，毫秒）：调用时读取。未设置、为空或非法都返回 null——
 * 调用方据此「拿不准就转发」，不能因为管理端没配这个变量就把重连拒掉。
 */
export function getDisconnectionTimeoutMs(): number | null {
  const parsed = envObjectSchema.shape.DISCONNECTION_TIMEOUT.safeParse(process.env.DISCONNECTION_TIMEOUT);
  if (!parsed.success) {
    if (process.env.DISCONNECTION_TIMEOUT !== undefined && process.env.DISCONNECTION_TIMEOUT !== '') {
      console.warn(
        `[env] DISCONNECTION_TIMEOUT 取值无效（需要正整数毫秒），按未设置处理: ${formatEnvError(parsed.error)}`
      );
    }
    return null;
  }
  return parsed.data ?? null;
}

function readBooleanEnv(name: 'HTTPS' | 'DEMO_ENABLED' | 'WEBHOOK_ALLOW_PRIVATE_NETWORKS'): {
  value: 'true' | 'false' | undefined;
} {
  const parsed = booleanEnvSchema.safeParse(process.env[name]);
  if (!parsed.success) {
    // 历史行为：只有字面量 'false' / 'true' 有意义，其它写法静默忽略；这里补一条告警便于排查
    if (process.env[name] !== undefined && process.env[name] !== '') {
      console.warn(`[env] ${name} 只接受 'true' / 'false'，当前值 "${process.env[name]}" 被忽略`);
    }
    return { value: undefined };
  }
  return { value: parsed.data };
}
