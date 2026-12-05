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

  // ---- 身份与连接 ----
  /** 数据目录, 默认 <cwd>/data */
  DATA_DIR: unsetIfBlank(nonEmptyString.default(path.join(process.cwd(), 'data'))),
  /** 机器唯一标识, 缺省每次加载配置时生成一个 uuid */
  MACHINE_ID: unsetIfBlank(nonEmptyString.optional()),
  /** 机器显示名称, 默认取主机名 */
  MACHINE_NAME: unsetIfBlank(nonEmptyString.optional()),
  /** 管理端 gRPC 地址, 格式 host:port, 默认 localhost:50051 */
  MANAGER_HOST: unsetIfBlank(hostPortSchema.default('localhost:50051')),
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
  logger.error('Machine config validation failed:', formatMachineEnvError(_validated.error));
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

    maxSessions: machineEnv.MAX_SESSIONS,
    sessionTimeout: machineEnv.SESSION_TIMEOUT,
    chromePath: machineEnv.CHROME_PATH || DEFAULT_CHROME_PATH,

    heartbeatInterval: machineEnv.HEARTBEAT_INTERVAL,

    disconnectionTimeout: machineEnv.DISCONNECTION_TIMEOUT,

    activityReportInterval: machineEnv.ACTIVITY_REPORT_INTERVAL,

    sessionActivityTimeout: machineEnv.SESSION_ACTIVITY_TIMEOUT,

    sessionIdleReclaimMinMs: machineEnv.SESSION_IDLE_RECLAIM_MIN_MS,

    dataDir: dataDir,

    tempDir: tempDir,
  };
}

export const CONFIG = loadConfig();

export default CONFIG;
