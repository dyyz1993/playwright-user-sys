import { v4 as uuidv4 } from 'uuid';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { z } from 'zod';
import { logger } from '@shared/utils/logger.js';

// ============================================================
// schema 积木：类型 + 范围在 schema 层面定死
// ============================================================

/** 空字符串当作未设置：`.env` 里写 `X=` 以前靠 `|| default` 落到默认值，这个行为保持不变 */
const unsetIfBlank = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value), schema);

/** 端口号：1..65535 的整数 */
const portSchema = z.coerce.number().int().min(1).max(65535);
/** 超时 / 间隔：正整数毫秒 */
const positiveIntSchema = z.coerce.number().int().positive();
/** 非空字符串 */
const nonEmptyString = z.string().trim().min(1);
/** 布尔开关：只认字面量 true / false（沿用管理端 env 的写法，取值时用 !== 'false' 判断） */
const booleanSchema = z.enum(['true', 'false']);

/**
 * 浏览器 profile 根目录（USER_DATA_DIR）。只能是绝对路径：相对路径按进程工作目录解析，
 * 而这个变量存在的意义就是让 profile 不跟着工作目录走。
 */
const userDataDirSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => path.isAbsolute(value), '必须是绝对路径（例如 /var/lib/machine/user-data）')
  .refine(isSafeUserDataRoot, '不能是根目录 / 或用户主目录：请指定一个专门存放浏览器 profile 的目录');

/**
 * USER_DATA_DIR 的最小合理性检查。
 *
 * 关闭会话和启动时的遗留清理，会对根目录下面由 userId / sessionId 推导出来的目录做递归删除
 * （resolvePathInsideRoots 负责挡住「根目录之外」的路径）。根目录本身如果配成 / 或用户主目录，
 * 一次错误推导就够删掉整盘 / 整个主目录里的东西，所以在加载配置时直接拒绝启动。
 */
function isSafeUserDataRoot(value: string): boolean {
  const resolved = path.resolve(value);
  return resolved !== path.parse(resolved).root && resolved !== path.resolve(os.homedir());
}

/** `host:port`，例：manager:50051；只支持 IPv4 / 域名，不支持 IPv6 字面量 */
const hostPortSchema = z
  .string()
  .regex(/^[^\s:]+:\d{1,5}$/, 'expected host:port format, e.g. manager:50051')
  .refine((value) => {
    const port = Number(value.slice(value.lastIndexOf(':') + 1));
    return port >= 1 && port <= 65535;
  }, 'port must be 1..65535');

/** 各平台 Chrome 可执行文件的默认路径 */
const DEFAULT_CHROME_PATH =
  process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.platform === 'linux'
      ? '/usr/bin/google-chrome-stable'
      : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

export const machineEnvSchema = z.object({
  // ---- 端口 ----
  /** gRPC 监听端口, 默认 50052 */
  MACHINE_GRPC_PORT: portSchema.default(50052),
  /** WebSocket 代理端口, 默认 8082（manager 侧同名变量默认 8081） */
  PROXY_PORT: portSchema.default(8082),
  /** 健康检查 HTTP 端口, 默认 9100 */
  MACHINE_HEALTH_PORT: unsetIfBlank(portSchema.default(9100)),
  /** 健康检查 HTTP 监听地址, 默认 0.0.0.0 */
  MACHINE_HEALTH_HOST: unsetIfBlank(nonEmptyString.default('0.0.0.0')),

  // ---- 会话 / 心跳（毫秒）----
  MAX_SESSIONS: positiveIntSchema.default(10),
  /**
   * 浏览器启动后等待客户端接入的超时（毫秒），默认 5 分钟，与管理端 SESSION_CONNECT_TIMEOUT_MS 对齐；
   * 必须是正数，0（关闭过期）仅管理端 SESSION_CONNECT_TIMEOUT_MS 支持
   */
  SESSION_TIMEOUT: positiveIntSchema.default(300000),
  HEARTBEAT_INTERVAL: positiveIntSchema.default(30000),
  DISCONNECTION_TIMEOUT: positiveIntSchema.default(10000),
  /**
   * 空闲巡检间隔（毫秒），默认 3000：每隔这么久检查一遍已连接会话有没有到 SESSION_ACTIVITY_TIMEOUT
   */
  ACTIVITY_REPORT_INTERVAL: positiveIntSchema.default(3000),
  /**
   * 已连接的会话，客户端连续多久没有发来任何数据消息就回收（毫秒），默认 30 分钟；0 = 关闭空闲回收。
   * ping / pong / close 这类控制帧不算活动（Python websockets 等客户端默认每 20 秒 ping 一次，脚本挂住时也一直「看起来活跃」）。
   *
   * 2026-12 之前这个变量并不生效：原始 CDP 代理连接上有一个每秒无条件刷新活动时间的定时器，
   * 所以 10 秒的旧默认值从没起过作用；默认值直接取 compose / .env.example 的部署配置一直在用的 30 分钟（#99）。
   */
  SESSION_ACTIVITY_TIMEOUT: unsetIfBlank(z.coerce.number().int().min(0).default(1_800_000)),
  /**
   * 提前回收（#100，资源紧张时管理端通过 gRPC ReclaimIdleSessions 发起）要求的最小空闲时长（毫秒），默认 5 分钟。
   * gRPC 端口没配密钥时没有鉴权：这个下限保证刚停顿几秒的会话不会被回收，管理端传来的阈值只能比它长。
   */
  SESSION_IDLE_RECLAIM_MIN_MS: positiveIntSchema.default(300_000),
  /**
   * 远程会话（REMOTE_BROWSERS_CONFIG，见 remote-browser/config.ts）保活 ping 间隔（毫秒），默认 45 秒。
   * 经机器端自己的 CDP 连接发 Browser.getVersion，兜住云侧的空闲回收
   */
  REMOTE_KEEPALIVE_PING_MS: unsetIfBlank(positiveIntSchema.default(45_000)),
  /**
   * 远程（云端）会话截图的 WebP 质量（1~100 整数），默认 50。
   * 云端到网关的下行链路慢，截图用 WebP（尺寸不变，字节约为 jpeg80 的一半）；本地会话仍是 jpeg 80
   */
  REMOTE_SCREENSHOT_QUALITY: unsetIfBlank(z.coerce.number().int().min(1).max(100).default(50)),

  // ---- 存储 / 清理（B-09）----
  /**
   * 共享会话结束（该用户最后一个）时清缓存、保留登录状态，默认开启；显式 false 关闭。
   * 清理清单是代码里的显式数组（storage-usage.service.ts），清单外的一个都不删
   */
  SHARED_CLEANUP_ON_CLOSE: unsetIfBlank(booleanSchema.default('true')),
  /** 孤儿会话目录（进程崩溃残留）保留小时数，默认 6；孤儿清理会跳过活跃会话的目录，缩短不会误删在跑的会话 */
  ORPHAN_USERDATA_MAX_AGE_HOURS: unsetIfBlank(positiveIntSchema.max(8760, '不能超过 8760（一年）').default(6)),
  /** 共享目录「N 天没使用」的过期天数（目录里最新一个文件的修改时间早于 N 天前才算过期），默认 30 */
  SHARED_CLEANUP_AGE_DAYS: unsetIfBlank(positiveIntSchema.max(3650, '不能超过 3650').default(30)),

  // ---- 身份与连接 ----
  /**
   * 数据目录, 默认 <cwd>/data。管 storageState 等临时目录、pid 登记表、截图目录和上传临时目录；
   * 浏览器 profile 根目录归 USER_DATA_DIR 管（不配时是 <cwd>/data/user-data，不跟 DATA_DIR 走）
   */
  DATA_DIR: unsetIfBlank(nonEmptyString.default(path.join(process.cwd(), 'data'))),
  /**
   * 浏览器 profile 根目录, 可选, 必须是绝对路径。不配置时是 <cwd>/data/user-data（逐字节不变，
   * 现有部署升级后路径不能动）。裸机按版本分目录部署时工作目录每换一次就找不到以前的 profile，必须配它
   */
  USER_DATA_DIR: unsetIfBlank(userDataDirSchema.optional()),
  /** 机器唯一标识, 缺省每次加载配置时生成一个 uuid */
  MACHINE_ID: unsetIfBlank(nonEmptyString.optional()),
  /** 机器显示名称, 默认取主机名 */
  MACHINE_NAME: unsetIfBlank(nonEmptyString.optional()),
  /** 管理端 gRPC 地址, 格式 host:port, 默认 localhost:50051 */
  MANAGER_HOST: unsetIfBlank(hostPortSchema.default('localhost:50051')),
  /**
   * 心跳里 CPU 使用率的口径（#119）：own = 只看机器自己的 CPU（容器内用 cgroup 自身的 CPU%，裸机就是宿主机全局），
   * 默认；host = 只用宿主机全局；max = max(自身, 宿主机全局)，2026-12 之前的旧行为。
   * 和别的负载共用宿主机时用默认的 own，否则别人的负载会让这台机器被判过载
   */
  MACHINE_CPU_USAGE_BASIS: unsetIfBlank(z.enum(['own', 'host', 'max']).default('own')),
  /** Chrome 可执行文件路径, 缺省按平台取默认值 */
  CHROME_PATH: unsetIfBlank(nonEmptyString.optional()),
  /** 机器对外 IP（或域名）, 缺省自动探测第一块非回环 IPv4 网卡 */
  MACHINE_IP: unsetIfBlank(nonEmptyString.optional()),
  /** gRPC 服务端共享密钥, 可选；必须与 manager 配同一个值 */
  GRPC_AUTH_SECRET: unsetIfBlank(z.string().min(1).optional()),
});

export type MachineEnv = z.infer<typeof machineEnvSchema>;

export function formatMachineEnvError(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');
}

export function parseMachineEnv(source: Record<string, string | undefined>): MachineEnv {
  const parsed = machineEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Machine config validation failed: ${formatMachineEnvError(parsed.error)}`);
  }
  return parsed.data;
}

const _validated = machineEnvSchema.safeParse(process.env);
if (!_validated.success) {
  // 这里是模块加载期：machine/config → logger → storage.config → machine/config 有加载环，
  // 可能正处在 logger 还没初始化完的加载序里，必须用 console 打出来（配置无效进程会立刻退出）
  console.error('Machine config validation failed:', formatMachineEnvError(_validated.error));
  throw new Error('Machine config validation failed');
}
export const machineEnv: MachineEnv = _validated.data;

/**
 * GRPC_AUTH_SECRET：调用时读取，未配置或为空串返回 undefined。
 * 不直接读 machineEnv 是为了和 manager 侧 getGrpcAuthSecret 一样，取值时机留给调用处。
 */
export function getGrpcAuthSecret(): string | undefined {
  const parsed = machineEnvSchema.shape.GRPC_AUTH_SECRET.safeParse(process.env.GRPC_AUTH_SECRET);
  if (!parsed.success) {
    logger.warn(`GRPC_AUTH_SECRET 取值无效，按未设置处理: ${formatMachineEnvError(parsed.error)}`);
    return undefined;
  }
  return parsed.data;
}

export interface MachineConfig {
  machineId: string;
  machineName: string;
  managerHost: string;
  grpcPort: number;
  proxyPort: number;
  /** 健康检查 HTTP 端口（注册时上报给管理端，管理端取截图按它回源） */
  healthPort: number;
  maxSessions: number;
  sessionTimeout: number;
  chromePath: string;
  heartbeatInterval: number;
  disconnectionTimeout: number;
  activityReportInterval: number;
  /** 已连接会话的空闲回收阈值（毫秒），<= 0 = 关闭 */
  sessionActivityTimeout: number;
  /** 提前回收的最小空闲时长（毫秒） */
  sessionIdleReclaimMinMs: number;
  /** 远程会话保活 ping 间隔（毫秒） */
  remoteKeepalivePingMs: number;
  dataDir: string;
  tempDir: string;
}

export function loadConfig(): MachineConfig {
  const dataDir = machineEnv.DATA_DIR;
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const tempDir = path.join(dataDir, 'temp');
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  return {
    machineId: machineEnv.MACHINE_ID || uuidv4(),
    machineName: machineEnv.MACHINE_NAME || os.hostname(),

    managerHost: machineEnv.MANAGER_HOST,
    grpcPort: machineEnv.MACHINE_GRPC_PORT,
    proxyPort: machineEnv.PROXY_PORT,
    healthPort: machineEnv.MACHINE_HEALTH_PORT,

    maxSessions: machineEnv.MAX_SESSIONS,
    sessionTimeout: machineEnv.SESSION_TIMEOUT,
    chromePath: machineEnv.CHROME_PATH || DEFAULT_CHROME_PATH,

    heartbeatInterval: machineEnv.HEARTBEAT_INTERVAL,

    disconnectionTimeout: machineEnv.DISCONNECTION_TIMEOUT,

    activityReportInterval: machineEnv.ACTIVITY_REPORT_INTERVAL,

    sessionActivityTimeout: machineEnv.SESSION_ACTIVITY_TIMEOUT,

    sessionIdleReclaimMinMs: machineEnv.SESSION_IDLE_RECLAIM_MIN_MS,

    remoteKeepalivePingMs: machineEnv.REMOTE_KEEPALIVE_PING_MS,

    dataDir: dataDir,

    tempDir: tempDir,
  };
}

export const CONFIG = loadConfig();

export default CONFIG;
