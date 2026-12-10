// 只用作类型扩展（declare module / extends），必须标 import type：
// playwright 的 TS 转换不剥离值形式的类型导入，真机 e2e 动态加载机器端模块时会在 ESM
// 链接阶段报 "fastify does not provide an export named 'FastifyRequest'"（tsc / vitest 不受影响）
import type { FastifyRequest, FastifyReply, RouteGenericInterface } from 'fastify';

export type {
  CreateSessionRequest as ZodCreateSessionRequest,
  SessionDetail as ZodSessionDetail,
} from '@schemas/index.js';
export type { MachineDetail as ZodMachineDetail, MachineBase as ZodMachineBase } from '@schemas/index.js';

// 扩展 FastifyRequest 类型
declare module 'fastify' {
  interface FastifyInstance {
    verifyJWT: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    verifyAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    verifyApiKey: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    verifyJWTOrApiKey: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    user?: {
      id: number;
      username: string;
      role: 'admin' | 'user';
    };
  }
}

// 扩展 Fastify 请求类型
export interface AuthenticatedRequest extends FastifyRequest {
  user: {
    id: number;
    username: string;
    role: 'admin' | 'user';
  };
}

// 扩展 Fastify 请求类型带参数
export interface AuthenticatedRequestWithParams<T> extends FastifyRequest<RouteGenericInterface & { Params: T }> {
  user: {
    id: number;
    username: string;
    role: 'admin' | 'user';
  };
}

// 用户角色
export enum UserRole {
  ADMIN = 'admin',
  USER = 'user',
}

// 用户状态
export enum UserStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  SUSPENDED = 'suspended',
}

// 实例状态
export enum InstanceStatus {
  IDLE = 'idle',
  RUNNING = 'running',
  ERROR = 'error',
  OFFLINE = 'offline',
}

// 会话状态
export enum SessionStatus {
  CREATED = 'created',
  CONNECTED = 'connected',
  DISCONNECTED = 'disconnected',
  EXPIRED = 'expired',
  ERROR = 'error',
  COMPLETED = 'completed',
}

// 基础响应类型
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

// 分页请求参数（从 URL 查询字符串解析，都是字符串类型）
export interface PaginationQuery {
  page?: string;
  limit?: string;
  sort?: string;
  order?: string;
  search?: string;
  role?: UserRole;
  status?: UserStatus;
}

// 分页响应
export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// 类型化的 Fastify 处理函数
export type TypedHandler<T = unknown, U = unknown> = (
  request: FastifyRequest<RouteGenericInterface & { Body: T }>,
  reply: FastifyReply
) => Promise<ApiResponse<U>>;

// 机器类型（machines.backend_type）：这台机器上的浏览器跑在哪
export type MachineBackendType = 'local' | 'remote';

// 调度档位（machines.scheduling_tier）：主力 = 有容量就一直用；扩容 = 主力都没有空位时介入；
// 兜底 = 主力和扩容都不行（含回收空闲会话之后）才用。云端网关第一次注册默认 fallback
export type SchedulingTier = 'primary' | 'overflow' | 'fallback';

export const SCHEDULING_TIERS: readonly SchedulingTier[] = ['primary', 'overflow', 'fallback'];

// 档位从低到高（调度时先看 primary，逐档上移）
export const TIER_ORDER: readonly SchedulingTier[] = ['primary', 'overflow', 'fallback'];

// 放置意图：这次请求允许落到哪类机器（local 只用本地 / any 都可以 / remote 只用云端）
export type CloudPlacement = 'local' | 'any' | 'remote';

/**
 * 云端用量流水（remote_browser_usage）的结束原因（PR-2b）。
 * 机器端 SessionStatusUpdate.reason 带来的字符串会照抄进列（列不设枚举约束），
 * 这组是管理端筛选 / 展示用的已知值。
 */
export const REMOTE_USAGE_END_REASONS = [
  'released',
  'disconnected',
  'idle_timeout',
  'activity_timeout',
  'machine_offline',
  'remote_disconnected',
  'swept',
  'expired',
] as const;

export type RemoteUsageEndReason = (typeof REMOTE_USAGE_END_REASONS)[number];

/** 流水的放置意图：auto 自动放置 / cloud_only 请求显式只要云端 */
export type RemoteUsagePlacement = 'auto' | 'cloud_only';

/** 云端网关自报的一个 provider（machines.remote_providers JSON 数组的元素） */
export interface RemoteProviderDescriptor {
  name: string;
  kind: string;
  maxConcurrent: number;
}

// 会话创建参数
// Note: Consider using ZodCreateSessionRequest from schemas for API validation
export interface SessionCreateOptions {
  userAgent?: string;
  proxy?: string;
  proxyBypass?: string;
  cookies?: Record<string, string>;
  localStorage?: Record<string, string>;
  viewport?: {
    width: number;
    height: number;
  };
  // 存储状态相关
  storageStatePath?: string;
  storageState?: {
    cookies?: Array<{
      name: string;
      value: string;
      domain: string;
      path: string;
      expires?: number;
      httpOnly?: boolean;
      secure?: boolean;
      sameSite?: 'Strict' | 'Lax' | 'None';
    }>;
    origins?: Array<{
      origin: string;
      localStorage: Array<{ name: string; value: string }>;
    }>;
  };
  // 共享用户数据目录
  // 当 sharedUserData 为 true 时，所有会话共享同一个用户数据目录
  // 当 sharedUserData 为 false 或未设置时，每个会话有独立的用户数据目录
  sharedUserData?: boolean;
  // 浏览器时区设置（IANA 时区名）
  timezone?: string;
  // 追加到 Chromium 启动命令行的参数，只放行白名单内的开关（见 shared/validation/browser-args.ts）
  browserArgs?: string[];
  // 是否允许使用云端浏览器：true 只用云端 / false 只用本地 / 不传由账号的 allow_cloud 决定
  cloud?: boolean;
}

/**
 * manager → machine：启动浏览器时交给 gRPC 命令层的选项
 * REST / WS / manager 侧 gRPC 三个入口共用；cookies / localStorage 到不了 machine，所以不在这里
 */
export type MachineLaunchOptions = Pick<
  SessionCreateOptions,
  | 'userAgent'
  | 'proxy'
  | 'proxyBypass'
  | 'viewport'
  | 'storageStatePath'
  | 'storageState'
  | 'sharedUserData'
  | 'timezone'
  | 'browserArgs'
> & {
  /** 会话归属的用户，machine 用它推导用户数据目录 */
  userId?: number;
};

// 实例机器信息
// Note: Consider using ZodMachineDetail from schemas for API responses
export interface MachineInfo {
  id: string;
  hostname: string;
  ip: string;
  grpcPort?: number;
  proxyPort?: number;
  /** 机器自报的健康检查 HTTP 端口（管理端取截图按它回源）；没报过为 null */
  healthPort: number | null;
  cpuUsage: number;
  memoryUsage: number;
  diskUsage: number;
  instanceCount: number;
  maxInstances: number;
  status: 'online' | 'offline' | 'busy';
  /** 机器类型（local 本地 / remote 云端网关），机器端注册自报 */
  backendType: MachineBackendType;
  /** 调度档位，管理员可改；云端网关第一次注册默认 fallback */
  schedulingTier: SchedulingTier;
  /** 云端网关自报的 provider 列表；本地机器为 null */
  remoteProviders: RemoteProviderDescriptor[] | null;
  lastSeen: Date;
}

// 机器实时状态
export interface MachineStatus {
  machine_id: string;
  name: string;
  ip: string;
  grpc_port: number;
  proxy_port: number;
  cpu_usage: number;
  memory_usage: number;
  /** 宿主机全局 CPU（%），只用来降权；没上报时不带 */
  host_cpu_usage?: number;
  disk_space: number;
  active_sessions: number;
  max_sessions: number;
  last_heartbeat: Date;
}

// Webhook 事件类型
export enum WebhookEventType {
  SESSION_CREATED = 'session.created',
  SESSION_CONNECTED = 'session.connected',
  SESSION_DISCONNECTED = 'session.disconnected',
  SESSION_EXPIRED = 'session.expired',
  SESSION_ERROR = 'session.error',
  CREDITS_LOW = 'credits.low',
  CREDITS_DEPLETED = 'credits.depleted',
}

// Webhook 事件数据
export interface WebhookEvent<T = unknown> {
  type: WebhookEventType;
  timestamp: string;
  data: T;
}

// 路由参数类型
export interface IdParams {
  id: string;
}
