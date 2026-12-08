import { EventEmitter } from 'events';
import { logger } from '@shared/utils/logger.js';
import type { MachineLaunchOptions } from '@shared/types/index.js';
import { MachineModel } from '../../models/machine.model.js';
import type { MachineMessage, ManagerMessage, MachineProtoPackage } from '../../shared/types/grpc.js';
import { ConnectionPool } from './connection-pool.js';
import { ConnectionCommands } from './connection-commands.js';
import { ConnectionMessageHandler } from './connection-message-handler.js';

export class MachineConnectionManager extends EventEmitter {
  private pool: ConnectionPool = new ConnectionPool();
  private commands: ConnectionCommands;
  private messageHandler: ConnectionMessageHandler;

  constructor() {
    super();
    this.commands = new ConnectionCommands(this.pool);
    this.messageHandler = new ConnectionMessageHandler(this.commands);
  }

  setProto(proto: MachineProtoPackage): void {
    this.pool.setProto(proto);
  }

  addConnection(
    machineId: string,
    call: import('@grpc/grpc-js').ServerDuplexStream<MachineMessage, ManagerMessage>
  ): void {
    this.pool.add(machineId, call);

    call.on('data', (message: MachineMessage) => {
      try {
        this.messageHandler.handle(machineId, message);
      } catch (error: unknown) {
        logger.error(`处理机器消息时出错 (${machineId}):`, error);
      }
    });

    call.on('end', () => {
      logger.info(`机器连接已结束: ${machineId}`);
      // 只有触发事件的仍是当前连接才移除：旧流被新流替换后迟到的事件不能把新流摘掉
      if (this.pool.get(machineId) === call) {
        void this.removeConnection(machineId);
      }
    });

    call.on('error', (error: unknown) => {
      logger.error(`机器连接错误 (${machineId}):`, error);
      if (this.pool.get(machineId) === call) {
        void this.removeConnection(machineId);
      }
    });

    MachineModel.update(machineId, { status: 'online' })
      .then(() => {
        logger.info(`机器状态已更新为在线: ${machineId}`);
      })
      .catch((error: unknown) => {
        logger.error(`更新机器状态失败 (${machineId}):`, error);
      });

    this.sendHeartbeatRequest(machineId);
  }

  async removeConnection(machineId: string): Promise<void> {
    await this.pool.remove(machineId);
  }

  isConnected(machineId: string): boolean {
    return this.pool.has(machineId);
  }

  getAllConnectedMachines(): string[] {
    return this.pool.getAllIds();
  }

  getActiveConnections(): string[] {
    return this.getAllConnectedMachines();
  }

  getConnection(machineId: string) {
    return this.pool.get(machineId);
  }

  async getClient(machineId: string) {
    return this.pool.getClient(machineId);
  }

  sendCloseBrowserCommand(machineId: string, sessionId: string): void {
    this.commands.sendCloseBrowserCommand(machineId, sessionId);
  }

  sendRestartCommand(machineId: string): void {
    this.commands.sendRestartCommand(machineId);
  }

  sendShutdownCommand(machineId: string): void {
    this.commands.sendShutdownCommand(machineId);
  }

  sendHeartbeatRequest(machineId: string): void {
    this.commands.sendHeartbeatRequest(machineId);
  }

  /**
   * 向所有已连接机器下发心跳请求。
   * 保证管理端→机器方向有周期性数据流（否则空闲系统里机器端收不到任何下行消息，
   * 其僵尸流检测会在 95 秒后误杀健康连接）。
   */
  sendHeartbeatRequestsToAll(): void {
    for (const machineId of this.pool.getAllIds()) {
      this.commands.sendHeartbeatRequest(machineId);
    }
  }

  async launchBrowser(machineId: string, sessionId: string, options: MachineLaunchOptions) {
    return this.commands.launchBrowser(machineId, sessionId, options);
  }

  async closeBrowser(machineId: string, sessionId: string) {
    return this.commands.closeBrowser(machineId, sessionId);
  }

  async reclaimIdleSessions(machineId: string, params: { minIdleMs: number; maxCount: number }) {
    return this.commands.reclaimIdleSessions(machineId, params);
  }

  /** 拉取一台机器的用户存储统计（B-09 存储接口的机器端汇总用） */
  async reportUserStorageUsage(machineId: string) {
    return this.commands.reportUserStorageUsage(machineId);
  }

  /** 下发用户数据清理（B-09 存储清理接口用） */
  async cleanupUserData(
    machineId: string,
    params: { userIds?: number[]; type: 'sessions' | 'shared' | 'all'; olderThanDays?: number }
  ) {
    return this.commands.cleanupUserData(machineId, params);
  }

  async requestScreenshot(machineId: string, sessionId: string) {
    return this.commands.requestScreenshot(machineId, sessionId);
  }

  async getMachineStatus(machineId: string) {
    return this.commands.getMachineStatus(machineId);
  }

  async transferFile(machineId: string, sessionId: string, filename: string, data: Buffer) {
    return this.commands.transferFile(machineId, sessionId, filename, data);
  }

  async downloadAndInjectFile(
    machineId: string,
    params: {
      sessionId: string;
      url: string;
      selector: string;
      frameSelector?: string;
      filename?: string;
      timeout?: number;
    }
  ) {
    return this.commands.downloadAndInjectFile(machineId, params);
  }

  async injectFile(
    machineId: string,
    params: {
      sessionId: string;
      machineFilePath: string;
      selector: string;
      frameSelector?: string;
    }
  ) {
    return this.commands.injectFile(machineId, params);
  }

  shutdown(): void {
    this.pool.clear();
  }
}
