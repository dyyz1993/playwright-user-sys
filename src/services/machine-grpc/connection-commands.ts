import * as grpc from '@grpc/grpc-js';
import { logger } from '@shared/utils/logger.js';
import { withGrpcAuthMetadata } from '@shared/grpc/auth.js';
import { getGrpcAuthSecret } from '../../config/env.js';
import { withDeadline } from './connection-types.js';
import type { ConnectionPool } from './connection-pool.js';
import type { MachineLaunchOptions } from '@shared/types/index.js';
import type {
  ManagerMessage,
  SessionResponse,
  SessionStatusUpdate,
  MachineStatusResponse,
  TransferFileResponse,
  FileInjectResponse,
  ReclaimIdleSessionsResponse,
  ReportUserStorageUsageResponse,
  CleanupUserDataResponse,
} from '../../shared/types/grpc.js';

export class ConnectionCommands {
  constructor(private pool: ConnectionPool) {}

  /** 每次调用都新建 Metadata：机器标识照旧带，配置了密钥再追加 gRPC 鉴权头 */
  private buildMetadata(machineId: string): grpc.Metadata {
    const metadata = new grpc.Metadata();
    metadata.set('machine_id', machineId);
    return withGrpcAuthMetadata(metadata, getGrpcAuthSecret());
  }

  sendCloseBrowserCommand(machineId: string, sessionId: string): void {
    try {
      const call = this.pool.get(machineId);
      if (!call) {
        logger.warn(`无法发送关闭浏览器命令，机器未连接: ${machineId}`);
        return;
      }

      call.write({ close_browser: { session_id: sessionId } });
      logger.info(`已发送关闭浏览器命令 (${machineId}, ${sessionId})`);
    } catch (error: unknown) {
      logger.error(`发送关闭浏览器命令失败 (${machineId}, ${sessionId}):`, error);
    }
  }

  sendRestartCommand(machineId: string): void {
    const call = this.pool.get(machineId);
    if (!call) {
      logger.warn(`无法发送重启命令，机器未连接: ${machineId}`);
      return;
    }

    try {
      call.write({ restart: { timestamp: Date.now() } });
      logger.info(`重启命令已发送 (${machineId})`);
    } catch (error: unknown) {
      logger.error(`发送重启命令失败 (${machineId}):`, error);
    }
  }

  /**
   * 这条命令到不了 machine：proto 的 ManagerMessage oneof 里没有 shutdown，序列化后是 0 字节，
   * machine 收到的是空对象。保留调用是为了不改变 deleteMachine 的现有行为（只断开连接、删记录）。
   * 不要"顺手"把它补进 proto——那会让删除在线机器变成关掉 machine 上的所有会话并让进程退出。
   */
  sendShutdownCommand(machineId: string): void {
    const call = this.pool.get(machineId);
    if (!call) {
      logger.warn(`无法发送关闭命令，机器未连接: ${machineId}`);
      return;
    }

    try {
      call.write({ shutdown: { timestamp: Date.now(), permanent: true } });
      logger.info(`已写入关闭命令 (${machineId})；该分支不在 proto 里，machine 不会收到`);
    } catch (error: unknown) {
      logger.error(`写入关闭命令失败 (${machineId}):`, error);
    }
  }

  sendHeartbeatRequest(machineId: string): void {
    const call = this.pool.get(machineId);
    if (!call) {
      logger.warn(`无法发送心跳请求，机器未连接: ${machineId}`);
      return;
    }

    try {
      call.write({ heartbeat_request: { timestamp: Date.now() } });
      logger.debug(`心跳请求已发送 (${machineId})`);
    } catch (error: unknown) {
      logger.error(`发送心跳请求失败 (${machineId}):`, error);
    }
  }

  async launchBrowser(machineId: string, sessionId: string, options: MachineLaunchOptions): Promise<SessionResponse> {
    if (!this.pool.has(machineId)) {
      throw new Error(`机器未连接: ${machineId}`);
    }

    const client = await this.pool.getClient(machineId);
    if (!client) {
      throw new Error(`无法获取机器的 gRPC 客户端: ${machineId}`);
    }

    logger.info(`向机器 ${machineId} 发送启动浏览器请求 (sessionId: ${sessionId})`);

    const protoOptions: Record<string, unknown> = {};

    if (options.userAgent) protoOptions.user_agent = options.userAgent;
    if (options.proxy) protoOptions.proxy = options.proxy;
    if (options.viewport) protoOptions.viewport = { width: options.viewport.width, height: options.viewport.height };
    // REST 入口的 browserArgs 已经过白名单；machine 侧还会再校验一次
    if (options.browserArgs && Array.isArray(options.browserArgs)) protoOptions.args = options.browserArgs;
    if (options.storageStatePath) protoOptions.storage_state_path = options.storageStatePath;

    if (options.storageState) {
      const storageState: Record<string, unknown> = {};
      if (options.storageState.cookies && Array.isArray(options.storageState.cookies)) {
        storageState.cookies = options.storageState.cookies.map((cookie: Record<string, unknown>) => ({
          name: cookie.name,
          value: cookie.value,
          domain: cookie.domain,
          path: cookie.path,
          expires: cookie.expires,
          http_only: cookie.httpOnly,
          secure: cookie.secure,
          same_site: cookie.sameSite,
        }));
      }
      if (options.storageState.origins && Array.isArray(options.storageState.origins)) {
        storageState.origins = options.storageState.origins.map((origin: Record<string, unknown>) => ({
          origin: origin.origin,
          localStorage: origin.localStorage,
        }));
      }
      protoOptions.storage_state = storageState;
    }

    if (options.sharedUserData !== undefined) protoOptions.shared_user_data = options.sharedUserData;
    if (options.timezone) protoOptions.timezone = options.timezone;
    if (options.proxyBypass) protoOptions.proxy_bypass = options.proxyBypass;
    // userDataDir 不再转发：用户数据目录由 machine 按 userId / sessionId 推导
    // （关闭会话时会对该目录做递归删除，不能让调用方指定路径）

    logger.info(`转换后的 proto 浏览器选项:`, protoOptions);

    const request = { session_id: sessionId, options: protoOptions, user_id: options.userId || 0 };
    const metadata = this.buildMetadata(machineId);

    return withDeadline(
      new Promise((resolve, reject) => {
        client.LaunchBrowser(request, metadata, (error: unknown, response: SessionResponse) => {
          if (error) {
            logger.error(`启动浏览器失败 (${machineId}, ${sessionId}):`, error);
            reject(error);
            return;
          }
          logger.info(`浏览器启动成功 (${machineId}, ${sessionId}, port: ${response.port})`);
          resolve(response);
        });
      }),
      30000,
      `LaunchBrowser ${machineId}`
    );
  }

  async closeBrowser(machineId: string, sessionId: string): Promise<boolean> {
    if (!this.pool.has(machineId)) {
      throw new Error(`机器未连接: ${machineId}`);
    }

    const client = await this.pool.getClient(machineId);
    if (!client) {
      throw new Error(`无法获取机器的 gRPC 客户端: ${machineId}`);
    }

    logger.info(`向机器 ${machineId} 发送关闭浏览器请求 (sessionId: ${sessionId})`);

    const request = { session_id: sessionId };
    const metadata = this.buildMetadata(machineId);

    return withDeadline(
      new Promise((resolve, reject) => {
        client.CloseBrowser(request, metadata, (error: unknown, response: SessionStatusUpdate) => {
          if (error) {
            logger.error(`关闭浏览器失败 (${machineId}, ${sessionId}):`, error);
            reject(error);
            return;
          }
          const success = response.status === 'closed';
          logger.info(`浏览器关闭${success ? '成功' : '失败'} (${machineId}, ${sessionId})`);
          resolve(success);
        });
      }),
      30000,
      `CloseBrowser ${machineId}`
    );
  }

  /**
   * 让机器按「最久没有客户端消息」的顺序回收最多 maxCount 个空闲会话（issue #100）。
   * 旧版本机器端没有这个 RPC，会回 UNIMPLEMENTED 错误，由调用方按「一个都没回收」处理。
   */
  async reclaimIdleSessions(
    machineId: string,
    params: { minIdleMs: number; maxCount: number }
  ): Promise<ReclaimIdleSessionsResponse> {
    if (!this.pool.has(machineId)) {
      throw new Error(`机器未连接: ${machineId}`);
    }

    const client = await this.pool.getClient(machineId);
    if (!client) {
      throw new Error(`无法获取机器的 gRPC 客户端: ${machineId}`);
    }

    logger.info(
      `向机器 ${machineId} 发送回收空闲会话请求 (空闲阈值 ${params.minIdleMs}ms, 最多 ${params.maxCount} 个)`
    );

    const request = { min_idle_ms: params.minIdleMs, max_count: params.maxCount };
    const metadata = this.buildMetadata(machineId);

    return withDeadline(
      new Promise((resolve, reject) => {
        client.ReclaimIdleSessions(request, metadata, (error: unknown, response: ReclaimIdleSessionsResponse) => {
          if (error) {
            logger.error(`回收空闲会话失败 (${machineId}):`, error);
            reject(error);
            return;
          }
          logger.info(
            `回收空闲会话请求完成 (${machineId}, 回收 ${response.reclaimed_session_ids.length} 个, 跳过 ${response.skipped} 个)`
          );
          resolve(response);
        });
      }),
      30000,
      `ReclaimIdleSessions ${machineId}`
    );
  }

  /**
   * 拉取一台机器的用户存储统计（B-09）。proto int64 在线上是字符串数字，这里统一归一成 number 再返回。
   * 旧版本机器端没有这个 RPC，会回 UNIMPLEMENTED 错误，由调用方按「这台机器没统计到」处理。
   */
  async reportUserStorageUsage(machineId: string): Promise<{
    users: Array<{
      user_id: number;
      sessions_size: number;
      shared_size: number;
      sessions_count: number;
      shared_last_modified_ms: number;
    }>;
    totalUserDataSize: number;
  }> {
    if (!this.pool.has(machineId)) {
      throw new Error(`机器未连接: ${machineId}`);
    }

    const client = await this.pool.getClient(machineId);
    if (!client) {
      throw new Error(`无法获取机器的 gRPC 客户端: ${machineId}`);
    }

    const metadata = this.buildMetadata(machineId);

    return withDeadline(
      new Promise((resolve, reject) => {
        client.ReportUserStorageUsage({}, metadata, (error: unknown, response: ReportUserStorageUsageResponse) => {
          if (error) {
            logger.error(`存储统计上报失败 (${machineId}):`, error);
            reject(error);
            return;
          }
          const users = (response?.users ?? []).map((user) => ({
            user_id: Number(user.user_id),
            sessions_size: Number(user.sessions_size),
            shared_size: Number(user.shared_size),
            sessions_count: Number(user.sessions_count),
            shared_last_modified_ms: Number(user.shared_last_modified_ms),
          }));
          logger.info(`存储统计上报完成 (${machineId}, ${users.length} 个用户)`);
          resolve({ users, totalUserDataSize: Number(response?.total_user_data_size ?? 0) });
        });
      }),
      30000,
      `ReportUserStorageUsage ${machineId}`
    );
  }

  /**
   * 下发用户数据清理（B-09）。旧版本机器端没有这个 RPC，会回 UNIMPLEMENTED 错误，
   * 由调用方按「这台机器没清到」处理（记进 skippedMachines）。
   */
  async cleanupUserData(
    machineId: string,
    params: { userIds?: number[]; type: 'sessions' | 'shared' | 'all'; olderThanDays?: number }
  ): Promise<{
    freed_space: number;
    deleted_count: number;
    skipped_user_ids: number[];
    details: Array<{ user_id: number; freed_space: number; deleted: boolean }>;
  }> {
    if (!this.pool.has(machineId)) {
      throw new Error(`机器未连接: ${machineId}`);
    }

    const client = await this.pool.getClient(machineId);
    if (!client) {
      throw new Error(`无法获取机器的 gRPC 客户端: ${machineId}`);
    }

    logger.info(
      `向机器 ${machineId} 发送清理用户数据请求 (type: ${params.type}, 用户数: ${params.userIds?.length ?? '全部'}, 过期天数: ${params.olderThanDays ?? '不过滤'})`
    );

    const request = {
      user_ids: params.userIds ?? [],
      type: params.type,
      older_than_days: params.olderThanDays ?? 0,
    };
    const metadata = this.buildMetadata(machineId);

    return withDeadline(
      new Promise((resolve, reject) => {
        client.CleanupUserData(request, metadata, (error: unknown, response: CleanupUserDataResponse) => {
          if (error) {
            logger.error(`清理用户数据失败 (${machineId}):`, error);
            reject(error);
            return;
          }
          logger.info(
            `清理用户数据完成 (${machineId}, 释放 ${response.freed_space} 字节, 删除 ${response.deleted_count} 个目录, 跳过 ${response.skipped_user_ids.length} 个用户)`
          );
          resolve({
            freed_space: Number(response.freed_space),
            deleted_count: Number(response.deleted_count),
            skipped_user_ids: (response.skipped_user_ids ?? []).map((id) => Number(id)),
            // 旧版机器端没有 details 字段（proto defaults 给空数组），按空处理
            details: (response.details ?? []).map((detail) => ({
              user_id: Number(detail.user_id),
              freed_space: Number(detail.freed_space),
              deleted: detail.deleted,
            })),
          });
        });
      }),
      30000,
      `CleanupUserData ${machineId}`
    );
  }

  async requestScreenshot(machineId: string, sessionId: string): Promise<void> {
    const call = this.pool.get(machineId);
    if (!call) {
      throw new Error(`机器未连接: ${machineId}`);
    }

    const message: ManagerMessage = { request_screenshot: { session_id: sessionId } };
    logger.info(`向机器 ${machineId} 发送截图请求 (sessionId: ${sessionId})`);
    call.write(message);
  }

  async getMachineStatus(machineId: string): Promise<{
    machine_id: string;
    online: boolean;
    cpu_usage: number;
    memory_usage: number;
    disk_space: number;
    active_sessions: number;
    max_sessions: number;
    timestamp: number;
  }> {
    if (!this.pool.has(machineId)) {
      return {
        machine_id: machineId,
        online: false,
        cpu_usage: 0,
        memory_usage: 0,
        disk_space: 0,
        active_sessions: 0,
        max_sessions: 0,
        timestamp: Date.now(),
      };
    }

    const client = await this.pool.getClient(machineId);
    if (!client) {
      throw new Error(`无法获取机器的 gRPC 客户端: ${machineId}`);
    }

    logger.info(`向机器 ${machineId} 发送获取状态请求`);

    const request = { machine_id: machineId };
    const metadata = this.buildMetadata(machineId);

    return withDeadline(
      new Promise((resolve, reject) => {
        client.GetMachineStatus(request, metadata, (error: unknown, response: MachineStatusResponse) => {
          if (error) {
            logger.error(`获取机器状态失败 (${machineId}):`, error);
            reject(error);
            return;
          }
          logger.info(`成功获取机器状态 (${machineId})`);
          resolve({
            machine_id: response.machine_id,
            online: response.online,
            cpu_usage: response.cpu_usage,
            memory_usage: response.memory_usage,
            disk_space: response.disk_space ?? 0,
            active_sessions: response.active_sessions,
            max_sessions: response.max_sessions,
            timestamp: response.timestamp,
          });
        });
      }),
      30000,
      `GetMachineStatus ${machineId}`
    );
  }

  async transferFile(
    machineId: string,
    sessionId: string,
    filename: string,
    data: Buffer
  ): Promise<TransferFileResponse> {
    const client = await this.pool.getClient(machineId);
    if (!client) throw new Error(`Machine ${machineId} 未连接`);
    const metadata = this.buildMetadata(machineId);
    return withDeadline(
      new Promise((resolve, reject) => {
        client.TransferFile(
          { session_id: sessionId, filename, data },
          metadata,
          (err: unknown, response: TransferFileResponse) => {
            if (err) return reject(err);
            resolve(response);
          }
        );
      }),
      30000,
      `TransferFile ${machineId}`
    );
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
  ): Promise<FileInjectResponse> {
    const client = await this.pool.getClient(machineId);
    if (!client) throw new Error(`Machine ${machineId} 未连接`);
    const metadata = this.buildMetadata(machineId);
    return withDeadline(
      new Promise((resolve, reject) => {
        client.DownloadAndInjectFile(
          {
            session_id: params.sessionId,
            url: params.url,
            selector: params.selector,
            frame_selector: params.frameSelector || '',
            filename: params.filename || '',
            download_timeout: params.timeout || 60000,
          },
          metadata,
          (err: unknown, response: FileInjectResponse) => {
            if (err) return reject(err);
            resolve(response);
          }
        );
      }),
      60000,
      `DownloadAndInjectFile ${machineId}`
    );
  }

  async injectFile(
    machineId: string,
    params: {
      sessionId: string;
      machineFilePath: string;
      selector: string;
      frameSelector?: string;
    }
  ): Promise<FileInjectResponse> {
    const client = await this.pool.getClient(machineId);
    if (!client) throw new Error(`Machine ${machineId} 未连接`);
    const metadata = this.buildMetadata(machineId);
    return withDeadline(
      new Promise((resolve, reject) => {
        client.InjectFile(
          {
            session_id: params.sessionId,
            machine_file_path: params.machineFilePath,
            selector: params.selector,
            frame_selector: params.frameSelector || '',
          },
          metadata,
          (err: unknown, response: FileInjectResponse) => {
            if (err) return reject(err);
            resolve(response);
          }
        );
      }),
      30000,
      `InjectFile ${machineId}`
    );
  }
}
