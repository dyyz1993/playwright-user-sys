import { CONFIG, MachineConfig, loadConfig } from './config.js';
import { getRemoteBrowserRuntime } from './remote-browser/config.js';
import { logger } from '@shared/utils/logger.js';
import { browserService } from './browser.service.js';
import { ProxyService } from './proxy.service.js';
import { startGrpcServer, GrpcClient, setGrpcServerConfig } from './grpc/index.js';
import { startHealthServer, stopHealthServer } from './health.service.js';
import retry from 'async-retry';
import path from 'path';
import { fileService } from './services/file.service.js';
import { getUserDataRoot } from './browser-utils.js';

// 机器端状态枚举
export enum MachineState {
  STARTING = 'starting',
  RUNNING = 'running',
  RECONNECTING = 'reconnecting',
  SHUTTING_DOWN = 'shutting_down',
  STOPPED = 'stopped',
}

/** 每满多少个每小时 tick 执行一次过期共享目录清理（24 = 每天一次）；天数阈值来自 SHARED_CLEANUP_AGE_DAYS */
export const SHARED_CLEANUP_EVERY_N_TICKS = 24;

/** 每小时清理 tick 的依赖（注入便于单测把间隔传小验证） */
export interface FileCleanupDeps {
  cleanupExpiredFiles: () => Promise<number>;
  cleanupOldScreenshots: () => Promise<number>;
  getActiveUserDataDirs: () => Set<string>;
  cleanupOrphanUserData: (activeDirs: Set<string>) => Promise<number>;
  cleanupExpiredSharedDirs: (activeDirs: Set<string>) => Promise<{ freedSpace: number; deletedCount: number }>;
}

/**
 * 每小时的清理 tick：三个原有清理（临时文件、过期截图、孤儿 user-data），
 * 另外每 sharedCleanupEveryTicks 次执行一次「过期共享目录清理」（B-09 起归机器端，管理端的 24 小时定时任务已删）。
 * 单个清理失败只记日志，不影响其它清理。
 */
export async function runFileCleanupTick(
  tick: number,
  deps: FileCleanupDeps,
  sharedCleanupEveryTicks: number = SHARED_CLEANUP_EVERY_N_TICKS
): Promise<void> {
  try {
    const count = await deps.cleanupExpiredFiles();
    if (count > 0) {
      logger.info(`已清理 ${count} 个过期临时文件目录`);
    }
  } catch (error: unknown) {
    logger.warn('定时清理临时文件失败:', error);
  }

  // 清理过期截图
  try {
    const screenshotCount = await deps.cleanupOldScreenshots();
    if (screenshotCount > 0) {
      logger.info(`已清理 ${screenshotCount} 个过期截图文件`);
    }
  } catch (error: unknown) {
    logger.warn('定时清理截图失败:', error);
  }

  // 清理孤儿 user-data 目录（进程崩溃残留）
  try {
    const activeDirs = deps.getActiveUserDataDirs();
    const orphanCount = await deps.cleanupOrphanUserData(activeDirs);
    if (orphanCount > 0) {
      logger.info(`已清理 ${orphanCount} 个孤儿 user-data 目录`);
    }
  } catch (error: unknown) {
    logger.warn('定时清理孤儿 user-data 失败:', error);
  }

  // 每天一次：清理「N 天没使用」的过期共享目录（最新一个文件的修改时间早于 N 天前）
  if (sharedCleanupEveryTicks > 0 && tick > 0 && tick % sharedCleanupEveryTicks === 0) {
    try {
      const activeDirs = deps.getActiveUserDataDirs();
      const result = await deps.cleanupExpiredSharedDirs(activeDirs);
      if (result.deletedCount > 0) {
        logger.info(`已清理 ${result.deletedCount} 个过期共享目录，释放 ${result.freedSpace} 字节`);
      } else {
        logger.info('没有过期共享目录需要清理');
      }
    } catch (error: unknown) {
      logger.warn('定时清理过期共享目录失败:', error);
    }
  }
}

/**
 * 机器端应用类
 * 负责管理机器服务的生命周期
 */
export class MachineServer {
  // 当前机器端状态
  private state: MachineState = MachineState.STOPPED;

  // 重连定时器
  private reconnectTimer: NodeJS.Timeout | null = null;

  // 是否有一轮重连正在执行（async-retry 还没结束）
  private reconnectInProgress = false;

  // 冷却定时器
  private cooldownTimer: NodeJS.Timeout | null = null;

  // 是否处于冷却期
  private inCooldown: boolean = false;

  // 冷却期时间（毫秒）
  private readonly COOLDOWN_PERIOD: number = 60000; // 1分钟

  // 配置
  private config: MachineConfig;

  // 代理服务实例（每个 MachineServer 拥有独立的实例）
  private proxyService: ProxyService;

  // gRPC 客户端实例（每个 MachineServer 拥有独立的实例）
  private grpcClient: GrpcClient;

  /**
   * 构造函数
   * @param customConfig 可选的自定义配置，用于测试环境
   */
  constructor(customConfig?: Partial<MachineConfig>) {
    if (customConfig) {
      // 如果提供了自定义配置，合并默认配置
      const defaultConfig = loadConfig();
      this.config = { ...defaultConfig, ...customConfig };
      logger.info('使用自定义配置初始化 MachineServer');
    } else {
      // 否则使用默认配置（从环境变量加载）
      this.config = CONFIG;
      logger.info('使用环境变量配置初始化 MachineServer');
    }

    // 创建独立的代理服务实例
    this.proxyService = new ProxyService(this.config);

    // 创建独立的 gRPC 客户端实例（使用此实例的配置）
    // 注意：GrpcClient 现在需要传入配置参数
    this.grpcClient = new GrpcClient(this.config);

    // 与管理端的流断开时 GrpcClient 会 emit('error')。EventEmitter 的 error 事件没有监听器会直接变成
    // 未捕获异常，而 server.ts 的进程级兜底注册得更早、会先 exit(1)：机器端一退，上面所有会话的
    // 浏览器都被带走（issue #86）。所以在这里接住，直接走重连。
    this.grpcClient.on('error', (error: Error) => this.handleGrpcConnectionLoss(error));
  }

  /**
   * 获取当前状态
   */
  getState(): MachineState {
    return this.state;
  }

  /**
   * 设置状态
   */
  private setState(newState: MachineState): void {
    const oldState = this.state;
    this.state = newState;
    logger.info(`机器端状态变更: ${oldState} -> ${newState}`);
  }

  /**
   * 数据落在哪：启动日志里打一行，部署完不用去翻每次启动浏览器的日志反推（issue #106）。
   * pid 登记目录和 getBrowserPidDir() 是同一个位置（这里不 import 它：app 的单测会 mock 那个模块）。
   */
  describeDataDirs(): string {
    const fileDirs = fileService.getDirs();
    return [
      `用户数据根目录=${getUserDataRoot()}`,
      `上传临时目录=${fileDirs.tempDir}`,
      `截图目录=${fileDirs.screenshotDir}`,
      `pid 登记目录=${path.join(this.config.dataDir, 'run', 'browser-pids')}`,
    ].join(' | ');
  }

  /**
   * 启动机器端
   */
  async start() {
    try {
      // 设置状态为启动中
      this.setState(MachineState.STARTING);

      // 远程浏览器后端（PR-1）：配置了 REMOTE_BROWSERS_CONFIG 时在这里完成加载与校验，
      // 坏配置（坏 JSON / 重复 name / 非法 kind / maxConcurrent < 1 / kind 缺必填字段）直接启动失败；
      // 未配置或文件不存在 = 功能关闭，这里不做任何事
      getRemoteBrowserRuntime();

      logger.info('机器端配置:', {
        machineId: this.config.machineId,
        machineName: this.config.machineName,
        managerHost: this.config.managerHost,
        proxyPort: this.config.proxyPort,
        grpcPort: this.config.grpcPort,
      });
      logger.info(`机器端数据目录: ${this.describeDataDirs()}`);

      // 设置 gRPC 服务器配置
      setGrpcServerConfig(this.config);

      // 启动 gRPC 服务器
      startGrpcServer(this.config.grpcPort);

      // 启动代理服务器（使用此实例的代理服务）
      this.proxyService.start();

      // 清理上次运行残留的过期临时文件（1小时前创建的）
      try {
        const { fileService } = await import('./services/file.service.js');
        const cleaned = await fileService.cleanupExpiredFiles(60 * 60 * 1000);
        if (cleaned > 0) {
          logger.info(`启动时清理了 ${cleaned} 个残留临时文件目录`);
        }
      } catch (cleanupError: unknown) {
        logger.warn('启动时清理临时文件失败:', cleanupError);
      }

      // 清理上次进程（kill -9 / OOM / 崩溃）遗留的浏览器进程：按 pid 登记表逐个核对后结束
      try {
        const { cleanupOrphanBrowsers } = await import('./browser-pid-registry.js');
        const { killed, skipped, removed } = await cleanupOrphanBrowsers();
        const cleaned = killed + skipped + removed;
        if (cleaned > 0) {
          logger.info(
            `启动时清理了 ${cleaned} 个上次进程遗留的浏览器 (结束进程: ${killed}, 跳过: ${skipped}, 仅清登记: ${removed})`
          );
        }
      } catch (orphanError: unknown) {
        logger.warn('启动时清理遗留浏览器进程失败:', orphanError);
      }

      // 注册机器（使用此实例的 gRPC 客户端）
      await this.grpcClient.register();

      // 连接到管理端（使用此实例的 gRPC 客户端）
      await this.grpcClient.connect();

      // 处理进程退出
      this.setupProcessHandlers();

      // 启动健康检查 HTTP 服务
      startHealthServer();

      // 启动定时清理过期临时文件（每小时清理一次）
      this.startFileCleanup();

      // 设置状态为运行中
      this.setState(MachineState.RUNNING);

      logger.info('机器端启动完成');
    } catch (error: unknown) {
      logger.error('启动机器端失败:', error);
      this.setState(MachineState.STOPPED);
      process.exit(1);
    }
  }

  /**
   * 重启机器端
   */
  async restart() {
    try {
      logger.info('正在重启机器端...');

      // 先停止所有服务
      await this.stop();

      // 等待一小段时间
      await new Promise((resolve) => setTimeout(resolve, 2000));

      // 重新启动服务
      await this.start();

      logger.info('机器端重启完成');
    } catch (error: unknown) {
      logger.error('重启机器端失败:', error);
      // 即使出错，也尝试重新启动
      this.setState(MachineState.STOPPED);
      this.start().catch((startError) => {
        logger.error('重启后启动机器端失败:', startError);
      });
    }
  }

  /**
   * 停止机器端
   */
  async stop() {
    try {
      // 如果已经在停止中或已停止，直接返回
      if (this.state === MachineState.SHUTTING_DOWN || this.state === MachineState.STOPPED) {
        logger.info(`机器端已经在${this.state === MachineState.SHUTTING_DOWN ? '停止中' : '停止状态'}，不需要重复停止`);
        return;
      }

      // 设置状态为停止中
      this.setState(MachineState.SHUTTING_DOWN);

      logger.info('正在停止机器端...');

      // 清除重连定时器
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }

      // 清除冷却定时器
      if (this.cooldownTimer) {
        clearTimeout(this.cooldownTimer);
        this.cooldownTimer = null;
      }

      // 清除文件清理定时器
      if (this.cleanupInterval) {
        clearInterval(this.cleanupInterval);
        this.cleanupInterval = null;
      }

      // 关闭所有浏览器实例
      await browserService.closeAllBrowsers();

      // 停止健康检查 HTTP 服务
      await stopHealthServer();

      // 停止代理服务器（使用此实例的代理服务）
      await this.proxyService.stop();

      // 停止 gRPC 服务器
      // 注意：我们没有实现 gRPC 服务器的停止方法
      // 在进程退出时，gRPC 服务器会自动关闭

      // 设置状态为已停止
      this.setState(MachineState.STOPPED);

      logger.info('机器端已停止');
    } catch (error: unknown) {
      logger.error('停止机器端失败:', error);
      // 即使出错，也设置状态为已停止
      this.setState(MachineState.STOPPED);
      process.exit(1);
    }
  }

  /**
   * 设置进程处理程序
   */
  private setupProcessHandlers() {
    // 处理进程退出
    process.on('SIGINT', this.handleExit.bind(this));
    process.on('SIGTERM', this.handleExit.bind(this));
    process.on('uncaughtException', this.handleUncaughtException.bind(this));
    process.on('unhandledRejection', this.handleUnhandledRejection.bind(this));
  }

  private cleanupInterval: NodeJS.Timeout | null = null;

  private startFileCleanup(intervalMs: number = 60 * 60 * 1000): void {
    let tick = 0;
    this.cleanupInterval = setInterval(async () => {
      tick++;
      await runFileCleanupTick(tick, {
        cleanupExpiredFiles: () => fileService.cleanupExpiredFiles(),
        cleanupOldScreenshots: () => fileService.cleanupOldScreenshots(),
        getActiveUserDataDirs: () => browserService.getActiveUserDataDirs(),
        cleanupOrphanUserData: (dirs) => fileService.cleanupOrphanUserData(dirs),
        cleanupExpiredSharedDirs: async (dirs) => {
          const { cleanupExpiredSharedDirs } = await import('./services/storage-usage.service.js');
          return cleanupExpiredSharedDirs(dirs);
        },
      });
    }, intervalMs);
  }

  /**
   * 处理进程退出
   */
  private async handleExit() {
    logger.info('收到退出信号，正在优雅地关闭...');
    await this.stop();
    process.exit(0);
  }

  /**
   * 处理未捕获的异常
   */
  private handleUncaughtException(error: Error) {
    logger.error('未捕获的异常:', error);

    // 如果机器端正在停止或已停止，不处理连接错误
    if (this.isStoppedOrStopping()) {
      logger.warn(`机器端当前状态为 ${this.state}，忽略连接错误`);
      return;
    }

    if (this.isGrpcConnectionError(error)) {
      this.handleGrpcConnectionLoss(error);
      return; // 不停止服务，不退出进程
    }

    // 对于其他严重错误，停止服务并退出
    this.stop()
      .then(() => process.exit(1))
      .catch((err: unknown) => {
        logger.error('Error during graceful stop:', err);
        process.exit(1);
      });
  }

  private isStoppedOrStopping(): boolean {
    return this.state === MachineState.SHUTTING_DOWN || this.state === MachineState.STOPPED;
  }

  /** 是否是管理端连接层面的错误（流断开、管理端不可达） */
  private isGrpcConnectionError(error: Error): boolean {
    const message = error.message ?? '';
    return (
      message.includes('UNAVAILABLE: Connection dropped') ||
      message.includes('UNAVAILABLE: No connection established') ||
      message.includes('ECONNREFUSED') ||
      message.includes('UNAVAILABLE')
    );
  }

  /**
   * 与管理端的连接断了：安排重连，不停止服务，也不退出进程。
   * 机器上的浏览器都是本进程的子进程，进程一退它们全部消失。
   */
  private handleGrpcConnectionLoss(error: Error) {
    logger.warn('检测到 gRPC 连接错误，将尝试重新连接而不是停止服务');

    if (this.isStoppedOrStopping()) {
      logger.warn(`机器端当前状态为 ${this.state}，忽略连接错误`);
      return;
    }

    // 设置状态为重连中
    this.setState(MachineState.RECONNECTING);

    // 断线期间心跳看门狗每 30 秒会再触发一次。已有重连在排队或进行中就不重复安排：
    // 两路重连会互相取消对方刚建好的流
    if (this.reconnectTimer || this.reconnectInProgress) {
      logger.debug('已有重连在排队或进行中，忽略重复的断线通知');
      return;
    }

    // 如果在冷却期，不立即重连
    if (this.inCooldown) {
      logger.warn('当前处于重连冷却期，等待冷却期结束后自动重试');
      return;
    }

    // 使用 async-retry 库进行重试
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectInProgress = true;
      try {
        // 再次检查状态，确保没有在停止中
        if (this.isStoppedOrStopping()) {
          logger.warn('机器端正在停止或已停止，取消重连');
          return;
        }

        await retry(
          async (bail: (_error: Error) => void, attemptNumber: number) => {
            try {
              // 再次检查状态
              if (this.isStoppedOrStopping()) {
                logger.warn('机器端正在停止或已停止，取消重连');
                bail(new Error('取消重连'));
                return;
              }

              logger.info(`执行第 ${attemptNumber} 次重连尝试...`);
              await this.grpcClient.connect();
              logger.info('重新连接成功');

              // 重连成功，设置状态为运行中
              this.setState(MachineState.RUNNING);
            } catch (err: unknown) {
              logger.error(`第 ${attemptNumber} 次重连失败:`, err);
              throw err; // 抛出错误，触发重试
            }
          },
          {
            retries: 10, // 最大重试次数
            factor: 2, // 指数退避因子
            minTimeout: 1000, // 最小重试间隔（毫秒）
            maxTimeout: 60000, // 最大重试间隔（毫秒）
            randomize: true, // 添加随机性，避免集体重试
            onRetry: (err: Error, attempt: number) => {
              logger.warn(`重连失败，将进行第 ${attempt} 次重试:`, err);
            },
          }
        ).catch((retryError: Error) => {
          logger.error('重连失败，已达到最大重试次数:', retryError);

          // 进入冷却期
          this.inCooldown = true;
          logger.warn(`进入重连冷却期，${this.COOLDOWN_PERIOD / 1000} 秒后将再次尝试`);

          // 设置冷却定时器
          this.cooldownTimer = setTimeout(() => {
            logger.info('冷却期结束，将再次尝试重连');
            this.inCooldown = false;

            // 冷却期结束后再次尝试重连
            setImmediate(() => this.handleGrpcConnectionLoss(error));
          }, this.COOLDOWN_PERIOD);
        });
      } catch (outerError: unknown) {
        logger.error('重连过程中发生外部错误:', outerError);
      } finally {
        this.reconnectTimer = null;
        this.reconnectInProgress = false;
      }
    }, 1000); // 等待 1 秒后开始重连
  }

  /**
   * 处理未处理的拒绝
   */
  private handleUnhandledRejection(reason: unknown) {
    logger.error('未处理的拒绝:', reason);

    // 如果是 Error 对象，交给 handleUncaughtException 处理
    if (reason instanceof Error) {
      this.handleUncaughtException(reason);
      return;
    }

    // 如果机器端正在停止或已停止，不处理连接错误
    if (this.state === MachineState.SHUTTING_DOWN || this.state === MachineState.STOPPED) {
      logger.warn(`机器端当前状态为 ${this.state}，忽略连接错误`);
      return;
    }

    // 检查是否是 gRPC 连接错误
    const isGrpcConnectionError =
      reason &&
      typeof reason === 'object' &&
      'message' in reason &&
      typeof (reason as { message: string }).message === 'string' &&
      ((reason as { message: string }).message.includes('UNAVAILABLE: Connection dropped') ||
        (reason as { message: string }).message.includes('UNAVAILABLE: No connection established') ||
        (reason as { message: string }).message.includes('ECONNREFUSED') ||
        (reason as { message: string }).message.includes('UNAVAILABLE'));

    if (isGrpcConnectionError) {
      // 创建一个 Error 对象并交给 handleUncaughtException 处理
      const error = new Error((reason as { message: string }).message || 'gRPC connection error');
      this.handleUncaughtException(error);
    }
  }
}

// 保存服务实例以便于优雅关闭
let machineServer: MachineServer;

/**
 * 启动机器端服务
 */
export async function startMachine() {
  machineServer = new MachineServer();
  await machineServer.start();
}

/**
 * 停止机器端服务
 */
export async function stopMachine() {
  if (machineServer) {
    await machineServer.stop();
  }
}

/**
 * 获取机器服务实例
 */
export function getMachineServer(): MachineServer | undefined {
  return machineServer;
}

export default MachineServer;
