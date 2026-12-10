import * as grpc from '@grpc/grpc-js';
import { logger } from '@shared/utils/logger.js';
import { browserService } from '../browser.service.js';
import { setGrpcConnected } from '../health.service.js';
import { getCpuUsages, getMemoryUsage, getDiskUsage } from './system-info.js';
import { managerMessageSchema } from './request.schema.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import type { ManagerMessage, HeartbeatRequest, MachineMessage } from '../../shared/types/grpc.js';

// 会话减少后补发心跳的去抖窗口：一批会话接连关闭（批量回收、重启清理）只补一条，不打出一串
const RESYNC_HEARTBEAT_DEBOUNCE_MS = 200;

export class ConnectionManager {
  private call: grpc.ClientDuplexStream<MachineMessage, ManagerMessage> | null = null;
  private connected: boolean = false;
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private resyncHeartbeatTimer: NodeJS.Timeout | null = null;
  private lastManagerDataAt: number = Date.now();
  private machineId: string;
  private onDisconnected: () => void;
  private onReconnectNeeded: () => void;

  constructor(machineId: string, onDisconnected: () => void, onReconnectNeeded: () => void) {
    this.machineId = machineId;
    this.onDisconnected = onDisconnected;
    this.onReconnectNeeded = onReconnectNeeded;
  }

  setCall(call: grpc.ClientDuplexStream<MachineMessage, ManagerMessage>): void {
    this.call = call;
  }

  setConnected(value: boolean): void {
    this.connected = value;
    setGrpcConnected(value);
  }

  isConnected(): boolean {
    return this.connected;
  }

  getCall(): grpc.ClientDuplexStream<MachineMessage, ManagerMessage> | null {
    return this.call;
  }

  setupStreamHandlers(call: grpc.ClientDuplexStream<MachineMessage, ManagerMessage>): void {
    this.call = call;
    // 新流从当前时刻起算，避免长时间断线后旧时间戳误杀刚重建的健康流
    this.lastManagerDataAt = Date.now();

    call.on('data', (message: ManagerMessage) => {
      try {
        this.lastManagerDataAt = Date.now();
        logger.debug(`收到管理端消息: ${JSON.stringify(message)}`);
        this.handleManagerMessage(message);
      } catch (dataError: unknown) {
        logger.error('处理管理端消息时出错:', dataError);
      }
    });

    call.on('end', () => {
      logger.info('管理端关闭了连接');
      this.connected = false;
      setGrpcConnected(false);
      // 别再往已经断掉的流里补心跳
      this.cancelResyncHeartbeat();
      // 心跳定时器保留运行：作为断线看门狗，每 30 秒触发 onReconnectNeeded 直至重连成功
      this.onDisconnected();
      this.onReconnectNeeded();
    });

    call.on('error', (error: unknown) => {
      logger.error('连接错误:', error);
      this.connected = false;
      setGrpcConnected(false);
      this.cancelResyncHeartbeat();

      if (
        error &&
        typeof error === 'object' &&
        'message' in error &&
        typeof error.message === 'string' &&
        error.message.includes('UNAVAILABLE: Connection dropped')
      ) {
        logger.warn('检测到 gRPC 连接断开错误，将在内部处理而不传播异常');
      }

      this.onReconnectNeeded();
    });
  }

  /**
   * 机器端心跳的载荷（三处心跳共用，保证字段一致）。
   * diskUsage 不传时不带磁盘使用率：响应管理端心跳请求这条路径要保持同步，不等磁盘统计
   */
  private buildHeartbeat(diskUsage?: number): MachineMessage['heartbeat'] {
    // 两个口径在同一次采样里取（宿主机差值只有一份状态，分开取第二次的差值是 0）
    const cpuUsages = getCpuUsages();
    return {
      timestamp: Date.now(),
      cpu_usage: cpuUsages.cpu,
      // 宿主机全局 CPU 单独上报：管理端只用来降权，过载判定只看上面的 cpu_usage
      host_cpu_usage: cpuUsages.hostCpu,
      memory_usage: getMemoryUsage(),
      disk_usage: diskUsage,
      active_sessions: browserService.getActiveSessions(),
      active_session_ids: browserService.sessionKeys(),
      session_last_activity_ms: browserService.sessionLastActivity(),
    };
  }

  async sendInitialHeartbeat(): Promise<void> {
    const diskUsage = await getDiskUsage();

    const heartbeat: MachineMessage = {
      machine_id: this.machineId,
      heartbeat: this.buildHeartbeat(diskUsage),
    };

    logger.info(`准备发送首次心跳消息: ${JSON.stringify(heartbeat)}`);

    if (this.call) {
      const writeResult = this.call.write(heartbeat);
      logger.info(`使用 write 方法发送消息结果: ${writeResult}`);
    }
  }

  startHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
    }

    this.heartbeatInterval = setInterval(async () => {
      if (this.connected && this.call) {
        // 僵尸流检测：连接标记为 true 但长时间收不到管理端任何消息
        // （典型场景：管理端重启导致本流变成孤儿流），cancel 触发 'error' → 走既有重连链
        const staleMs = Date.now() - this.lastManagerDataAt;
        if (staleMs > 95000) {
          logger.warn(`检测到僵尸流（${Math.round(staleMs / 1000)} 秒未收到管理端数据），cancel 当前流以强制重建连接`);
          this.lastManagerDataAt = Date.now();
          try {
            this.call.cancel();
          } catch (cancelError: unknown) {
            logger.warn('取消僵尸流失败:', cancelError);
          }
          return;
        }
      }
      if (!this.connected) {
        try {
          const { getMachineServer } = await import('../index.js');
          const machineServer = getMachineServer();
          const machineState = machineServer?.getState();

          if (!machineServer || machineState === 'shutting_down' || machineState === 'stopped') {
            logger.warn(`心跳检测到连接已断开，但机器端当前状态为 ${machineState || 'undefined'}，取消重连`);
            return;
          }

          logger.warn('心跳检测到连接已断开');
          this.onReconnectNeeded();
        } catch (stateError: unknown) {
          logger.error('心跳定时器中获取机器端状态失败:', stateError);
          this.onReconnectNeeded();
        }
        return;
      }

      this.sendHeartbeat();
    }, 30000);

    logger.info('已启动心跳定时器，每 30 秒发送一次心跳');
  }

  stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
      logger.info('已停止心跳定时器');
    }
    this.cancelResyncHeartbeat();
  }

  /**
   * 会话数减少（浏览器真正关闭、从会话表移除）后尽快补一条心跳：让管理端立刻按
   * max(库内活跃会话, 机器上报) 把实例计数校正回来，不用等下一个心跳周期。
   * 竞态背景：释放路径是管理端先结算落库（实例数 −1）再让机器关浏览器，机器在收到关闭
   * 请求之前发出的心跳可能在结算之后才被处理，把实例数写回旧值（上报 1、库里 0），
   * 期间「释放完马上再建」会被误拒。
   *
   * 只补减少不补增加：会话从创建那一刻起管理端就在库里算着它（建会话事务里 instance_count +1），
   * 启动期上报反而可能把刚结算过的计数写回去。
   *
   * 去抖 RESYNC_HEARTBEAT_DEBOUNCE_MS：窗口内的多次关闭合并成一条；到点走 sendHeartbeat，
   * 出错处理、断线判定沿用既有逻辑。未连接时直接忽略。
   */
  requestHeartbeatSoon(reason: string): void {
    if (!this.connected || !this.call) {
      logger.debug(`跳过补发心跳（未连接）: ${reason}`);
      return;
    }
    // 已有待发的补发就复用：去抖窗口内的多次关闭合并成一条
    if (this.resyncHeartbeatTimer) {
      return;
    }
    this.resyncHeartbeatTimer = setTimeout(() => {
      this.resyncHeartbeatTimer = null;
      // end/error 会清定时器，这里是兜底：到点时连接可能已经断开，不能再往旧流里写
      if (!this.connected || !this.call) {
        logger.debug(`补发心跳时已断开，放弃: ${reason}`);
        return;
      }
      logger.info(`会话减少后补发心跳 (${reason})`);
      this.sendHeartbeat();
    }, RESYNC_HEARTBEAT_DEBOUNCE_MS);
    // 不持有事件循环：进程该退出时别被这个定时器拖着
    this.resyncHeartbeatTimer.unref();
  }

  /** 清掉还没到点的补发定时器（流断开 / 停止时调用） */
  private cancelResyncHeartbeat(): void {
    if (this.resyncHeartbeatTimer) {
      clearTimeout(this.resyncHeartbeatTimer);
      this.resyncHeartbeatTimer = null;
    }
  }

  private async sendHeartbeat(): Promise<void> {
    if (!this.connected || !this.call) {
      logger.warn('无法发送心跳，连接已断开或 call 对象为空');
      return;
    }

    try {
      const diskUsage = await getDiskUsage();

      const heartbeat: MachineMessage = {
        machine_id: this.machineId,
        heartbeat: this.buildHeartbeat(diskUsage),
      };

      logger.debug(`心跳消息内容: ${JSON.stringify(heartbeat)}`);

      const writeResult = this.call.write(heartbeat);
      if (writeResult === false) {
        logger.warn('发送心跳消息缓冲区已满，等待排空');
      } else {
        logger.debug('心跳消息发送成功');
      }
    } catch (error: unknown) {
      logger.error('发送心跳消息失败:', error);

      this.connected = false;
      setGrpcConnected(false);

      try {
        const { getMachineServer } = await import('../index.js');
        const machineServer = getMachineServer();
        const machineState = machineServer?.getState();

        if (!machineServer || machineState === 'shutting_down' || machineState === 'stopped') {
          logger.warn(`心跳发送失败，但机器端当前状态为 ${machineState || 'undefined'}，取消重连`);
          return;
        }

        this.onReconnectNeeded();
      } catch (stateError: unknown) {
        logger.error('心跳发送失败后获取机器端状态失败:', stateError);
        this.onReconnectNeeded();
      }
    }
  }

  private async handleManagerMessage(rawMessage: ManagerMessage): Promise<void> {
    try {
      // 管理端流里的命令会直接触发关浏览器 / 重启 / 退出进程，形状不对的一律忽略，不让流崩掉
      const parsed = managerMessageSchema.safeParse(rawMessage);
      if (!parsed.success) {
        logger.warn(`忽略不合法的管理端消息: ${formatZodIssues(parsed.error)}`);
        return;
      }
      const message = parsed.data;

      if (message.heartbeat_request) {
        logger.debug(`收到心跳请求: ${JSON.stringify(message.heartbeat_request)}`);
        this.handleHeartbeatRequest(message.heartbeat_request ?? {});
        return;
      }

      if (message.close_browser) {
        const { session_id } = message.close_browser;
        logger.info(`收到关闭浏览器命令 (sessionId: ${session_id})`);

        browserService
          .closeBrowser(session_id)
          .then((success) => {
            logger.info(`应管理端要求关闭浏览器${success ? '成功' : '失败'} (sessionId: ${session_id})`);
          })
          .catch((error: unknown) => {
            logger.error(`应管理端要求关闭浏览器出错 (sessionId: ${session_id}):`, error);
          });
        return;
      }

      if (message.restart) {
        logger.info(`收到重启命令，准备重启机器服务`);

        try {
          await browserService.closeAllBrowsers();
          logger.info(`已关闭所有浏览器实例`);

          const { getMachineServer } = await import('../index.js');
          const machineServer = getMachineServer();

          if (!machineServer) {
            logger.error(`无法获取机器服务实例`);
            return;
          }

          logger.info(`开始重启机器服务...`);
          await machineServer.restart();
          logger.info(`机器服务重启指令已发送`);
        } catch (error: unknown) {
          logger.error(`重启机器服务失败:`, error);
        }
        return;
      }

      // 死代码：proto 的 ManagerMessage oneof 里没有 shutdown，这条分支在线上永远走不到
      //（manager 发的 shutdown 序列化后是 0 字节，到这里是空对象，会被下面按未知消息处理）。
      // 保留是因为补进 proto 属于行为变更，需要单独决定。
      if (message.shutdown) {
        logger.info(`收到永久关闭命令，准备停止机器服务并退出`);

        try {
          await browserService.closeAllBrowsers();
          logger.info(`已关闭所有浏览器实例`);

          const { getMachineServer } = await import('../index.js');
          const machineServer = getMachineServer();

          if (!machineServer) {
            logger.error(`无法获取机器服务实例`);
            return;
          }

          logger.info(`开始停止机器服务...`);
          await machineServer.stop();
          logger.info(`机器服务已停止，准备退出进程`);

          try {
            const fs = await import('fs/promises');
            await fs.writeFile('.machine_deleted', 'true');
            logger.info(`已创建机器删除标记文件`);
          } catch (fsError: unknown) {
            logger.error(`创建机器删除标记文件失败:`, fsError);
          }

          setTimeout(() => {
            logger.info(`收到永久关闭命令，进程即将退出`);
            process.exit(0);
          }, 1000);
        } catch (error: unknown) {
          logger.error(`处理永久关闭命令失败:`, error);
        }
        return;
      }

      if (message.request_screenshot) {
        const { session_id } = message.request_screenshot;
        logger.info(`收到截图请求 (sessionId: ${session_id})`);
        browserService
          .takeScreenshot(session_id)
          .then((url) => {
            if (url) {
              logger.info(`截图完成 (sessionId: ${session_id}): ${url}`);
              return;
            }
            // 截图失败也要回报：管理端的截图接口在等这个会话的新图，不回报它只能等到超时才放行
            logger.warn(`截图失败，回报管理端 (sessionId: ${session_id})`);
            this.sendSessionScreenshotFailed(session_id);
          })
          .catch((error: unknown) => {
            logger.error(`截图失败 (sessionId: ${session_id}):`, error);
            this.sendSessionScreenshotFailed(session_id);
          });
        return;
      }

      logger.warn(`收到未知类型的消息来自管理服务器: ${JSON.stringify(message)}`);

      for (const key in message) {
        logger.debug(
          `消息字段 ${key}: ${typeof (message as Record<string, unknown>)[key]}, 值: ${JSON.stringify((message as Record<string, unknown>)[key])}`
        );
      }
    } catch (error: unknown) {
      logger.error(`处理来自管理服务器的消息时出错:`, error);
    }
  }

  /**
   * 截图失败回报（session_screenshot_failed）：让管理端立刻放行等这个会话新截图的请求，
   * 不用等它超时。成功路径不走这里（由 browserService 的 sessionScreenshot 事件回报 session_screenshot）。
   */
  private sendSessionScreenshotFailed(sessionId: string): void {
    if (!this.connected || !this.call) {
      logger.warn(`无法发送截图失败回报，未连接到管理服务器 (sessionId: ${sessionId})`);
      return;
    }

    const message: MachineMessage = {
      machine_id: this.machineId,
      session_screenshot_failed: { session_id: sessionId },
    };

    try {
      const writeResult = this.call.write(message);
      if (writeResult === false) {
        logger.warn(`发送截图失败回报缓冲区已满，等待排空 (sessionId: ${sessionId})`);
      }
    } catch (error: unknown) {
      logger.error(`发送截图失败回报失败 (sessionId: ${sessionId}):`, error);
    }
  }

  private handleHeartbeatRequest(_request: HeartbeatRequest): void {
    try {
      const response: MachineMessage = {
        machine_id: this.machineId,
        heartbeat: this.buildHeartbeat(),
      };

      if (!this.connected) {
        logger.error(`无法发送心跳响应，未连接到管理服务器`);
        return;
      }

      if (!this.call) {
        logger.error(`无法发送心跳响应，call 对象为空`);
        return;
      }

      const writeResult = this.call.write(response);
      if (writeResult === false) {
        logger.warn(`发送心跳响应缓冲区已满，等待排空`);
      } else {
        logger.debug(`心跳响应发送成功`);
      }
    } catch (error: unknown) {
      logger.error(`处理心跳请求失败:`, error);
    }
  }
}
