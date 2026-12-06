import { MachineModel } from '../models/machine.model.js';
import { logger } from '@shared/utils/logger.js';
import { connectionManager } from './machine-grpc/index.js';
import { handleMachineOfflineSessions } from './machine-offline.service.js';
import { memoryStore } from './memory-store.service.js';

// 机器离线超时时间（毫秒）
const MACHINE_OFFLINE_TIMEOUT = 30000; // 30秒，减少超时时间以更快检测离线机器

// 每隔多少次定时器触发执行一次 forceCheckAllMachines
const FORCE_CHECK_INTERVAL_TICKS = 10;
let forceCheckTickCount = 0;

/**
 * 检查机器状态
 *
 * 这里的「机器是否活着」读的是内存里的 last_heartbeat（machine.last_heartbeat），不依赖数据库：
 * 心跳时刻在收到心跳消息时就写内存（ConnectionMessageHandler.handleHeartbeat 开头的
 * memoryStore.touchMachineHeartbeat），早于查库 / 落库。所以即使数据库断连、
 * Knex 拿连接卡住，只要机器的流还通、心跳还在发，这里就不会把它判成心跳超时。
 */
export async function checkMachineStatus(): Promise<void> {
  try {
    // 优先使用内存中的机器数据
    const memoryMachines = memoryStore.getAllMachines();
    logger.debug(`从内存中获取到 ${memoryMachines.length} 台机器`);

    // 如果内存中没有数据，则从数据库加载
    if (memoryMachines.length === 0) {
      await memoryStore.loadInitialData();
    }

    // 再次获取内存中的机器数据
    const machines = memoryStore.getAllMachines();
    logger.debug(`检查 ${machines.length} 台机器的状态`);

    const now = new Date();

    // 检查每台机器的状态
    for (const machine of machines) {
      try {
        // 检查机器最后心跳时间
        const lastHeartbeat = machine.last_heartbeat;

        // 如果机器没有心跳或心跳超时，标记为离线
        if (now.getTime() - lastHeartbeat.getTime() > MACHINE_OFFLINE_TIMEOUT) {
          // 如果机器当前是在线状态，则标记为离线并处理其上的会话
          if (machine.online) {
            logger.warn(`机器 ${machine.machine_id} 心跳超时，标记为离线`);

            // 在内存中标记机器为离线
            memoryStore.markMachineOffline(machine.machine_id);

            // 同时在数据库中标记机器为离线（作为备份）
            await MachineModel.update(machine.machine_id, { status: 'offline' });

            // 统一走离线会话结算（只结算 created / connected，按差额扣点、发 webhook）
            await handleMachineOfflineSessions(machine.machine_id, '机器离线：心跳超时');
          }
        }
      } catch (error: unknown) {
        logger.error(`检查机器 ${machine.machine_id} 状态时出错:`, error);
      }
    }

    // 清理过期的会话数据
    memoryStore.cleanupOldSessions();
  } catch (error: unknown) {
    logger.error('检查机器状态时出错:', error);
  }
}

/**
 * 强制检查所有机器状态
 * 根据实际连接情况更新机器状态
 */
export async function forceCheckAllMachines(): Promise<void> {
  try {
    // 获取所有标记为在线的机器
    const onlineMachines = await MachineModel.findByStatus('online');
    logger.debug(`数据库中有 ${onlineMachines.items.length} 台标记为在线的机器`);

    // 获取实际连接的机器ID列表
    const connectedMachineIds = connectionManager.getAllConnectedMachines();
    logger.debug(`实际有 ${connectedMachineIds.length} 台已连接的机器`);

    // 将不在连接列表中的"在线"机器标记为离线
    let updatedCount = 0;
    for (const machine of onlineMachines.items) {
      if (connectedMachineIds.includes(machine.id)) {
        continue;
      }
      // 逐台隔离：一台机器处理出错不能中断其余机器的离线结算
      try {
        logger.warn(`机器 ${machine.id} 标记为在线但实际未连接，正在更新状态`);
        await MachineModel.update(machine.id, { status: 'offline' });
        memoryStore.markMachineOffline(machine.id);

        // 统一走离线会话结算
        await handleMachineOfflineSessions(machine.id, '机器离线：连接不存在');
        updatedCount++;
      } catch (machineError: unknown) {
        logger.error(`强制检查时处理机器 ${machine.id} 失败:`, machineError);
      }
    }

    logger.debug(`强制检查完成，共更新了 ${updatedCount} 台机器的状态`);
  } catch (error: unknown) {
    logger.error('强制检查机器状态失败:', error);
  }
}

/**
 * 清理长时间未活动的机器记录
 */
export async function cleanupOldMachines(daysThreshold: number = 30): Promise<void> {
  try {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - daysThreshold);

    // 删除长时间未活动的离线机器
    const result = await MachineModel.deleteOldMachines(cutoffDate);

    logger.debug(`已清理 ${result} 台长时间未活动的机器记录`);
  } catch (error: unknown) {
    logger.error('清理旧机器记录失败:', error);
  }
}

/**
 * 启动机器监控服务
 */
export async function startMachineMonitor(intervalMs: number = 30000): Promise<NodeJS.Timeout> {
  forceCheckTickCount = 0;
  logger.debug(`启动机器监控服务，检查间隔: ${intervalMs}ms`);

  // 首先从数据库加载初始数据到内存
  try {
    await memoryStore.loadInitialData();
    logger.debug('已从数据库加载初始数据到内存');
  } catch (error: unknown) {
    logger.error('从数据库加载初始数据失败:', error);
  }

  // 立即执行一次强制检查
  try {
    await forceCheckAllMachines();
    logger.debug('初始机器状态强制检查完成');
  } catch (error: unknown) {
    logger.error('初始机器状态强制检查失败:', error);
  }

  // 立即执行一次常规检查
  try {
    await checkMachineStatus();
    logger.debug('初始机器状态检查完成');
  } catch (error: unknown) {
    logger.error('初始机器状态检查失败:', error);
  }

  // 设置定时器定期检查
  const mainTimer = setInterval(() => {
    // 周期性向已连接机器下发心跳请求：机器端依赖下行数据流做僵尸流检测
    // （95s 无下行数据即 cancel 重连），空闲系统若无此下发会被误判为僵尸流
    connectionManager.sendHeartbeatRequestsToAll();

    checkMachineStatus().catch((error) => {
      logger.error('定期机器状态检查失败:', error);
    });

    // 每 FORCE_CHECK_INTERVAL_TICKS 次检查执行一次强制检查（默认 30 秒周期下即每 5 分钟）。
    // 按 tick 计数而不是看墙上时钟：30 秒周期的定时器几乎命中不了「分钟数是 5 的倍数且秒数 < 10」的窗口。
    forceCheckTickCount = (forceCheckTickCount + 1) % FORCE_CHECK_INTERVAL_TICKS;
    if (forceCheckTickCount === 0) {
      forceCheckAllMachines().catch((error: unknown) => {
        logger.error('强制机器状态检查失败:', error);
      });
    }

    const now = new Date();
    // 每天凌晨执行一次清理
    if (now.getHours() === 0 && now.getMinutes() === 0 && now.getSeconds() < 10) {
      cleanupOldMachines().catch((error) => {
        logger.error('清理旧机器记录失败:', error);
      });
    }
  }, intervalMs);

  return mainTimer;
}

/**
 * 停止机器监控服务
 */
export function stopMachineMonitor(timerId: NodeJS.Timeout): void {
  if (timerId) {
    clearInterval(timerId);
    logger.debug('机器监控服务已停止');
  }
}

export default {
  checkMachineStatus,
  forceCheckAllMachines,
  cleanupOldMachines,
  startMachineMonitor,
  stopMachineMonitor,
};
