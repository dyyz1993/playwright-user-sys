import { logger } from '@shared/utils/logger.js';

/**
 * 机器心跳时刻追踪（管理端，进程内纯内存）
 *
 * 分配会话时需要判断机器的 CPU / 内存指标是否新鲜。数据库里的 last_seen 是不带时区的字符串
 * （生产 MySQL 开了 dateStrings），new Date() 会按进程本地时区解析，时区对不上时新鲜度判断就失效。
 * 这里直接记下管理端收到心跳的时刻，不依赖数据库和时区。
 *
 * 注意：本模块不 import 任何 model 或 machine-grpc 模块，避免循环依赖。
 * 机器断线（ConnectionPool.remove）时清掉记录；刚重连还没发心跳的机器按"未知"处理。
 */

const lastHeartbeatAt = new Map<string, number>();

/** 记录一次心跳；now 默认取当前时间（毫秒时间戳） */
export function noteHeartbeat(machineId: string, now: number = Date.now()): void {
  lastHeartbeatAt.set(machineId, now);
}

/** 最近一次心跳的接收时刻；没有记录返回 undefined */
export function getLastHeartbeatAt(machineId: string): number | undefined {
  return lastHeartbeatAt.get(machineId);
}

/** 机器断线时移除记录 */
export function forgetMachine(machineId: string): void {
  if (lastHeartbeatAt.delete(machineId)) {
    logger.debug(`已清除机器心跳记录 (${machineId})`);
  }
}

/** 仅供测试重置 */
export function resetHeartbeatTracker(): void {
  lastHeartbeatAt.clear();
}
