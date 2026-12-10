import * as grpc from '@grpc/grpc-js';
import os from 'os';
import path from 'path';
import { ZodError } from 'zod';
import { logger } from '@shared/utils/logger.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import { browserService } from '../browser.service.js';
import { getCpuUsage } from './system-info.js';
import { parseLaunchBrowserRequest } from './launch-request.schema.js';
import { summarizeSessionOptions } from '../../utils/session-options-summary.js';
import {
  closeBrowserRequestSchema,
  createInjectFileRequestSchema,
  downloadAndInjectFileRequestSchema,
  transferFileRequestSchema,
  reclaimIdleSessionsRequestSchema,
  cleanupUserDataRequestSchema,
} from './request.schema.js';
import type { BrowserLaunchOptions } from '../types.js';
import type {
  LaunchBrowserRequest,
  SessionResponse,
  CloseBrowserRequest,
  SessionStatusUpdate,
  MachineStatusRequest,
  MachineStatusResponse,
  MachineMessage,
  ManagerMessage,
  RegisterRequest,
  RegisterResponse,
  TransferFileRequest,
  TransferFileResponse,
  ReclaimIdleSessionsRequest,
  ReclaimIdleSessionsResponse,
  ReportUserStorageUsageRequest,
  ReportUserStorageUsageResponse,
  CleanupUserDataRequest,
  CleanupUserDataResponse,
  DownloadAndInjectFileRequest,
  InjectFileRequest,
  FileInjectResponse,
} from '../../shared/types/grpc.js';
import type { ServerUnaryCall, sendUnaryData, ServerDuplexStream } from '@grpc/grpc-js';

/** gRPC 端口没有鉴权：入参校验失败统一回 INVALID_ARGUMENT，错误文案里带字段名 */
function invalidArgument(what: string, error: ZodError) {
  return {
    code: grpc.status.INVALID_ARGUMENT,
    message: `无效的${what}: ${formatZodIssues(error)}`,
  };
}

let activeUploads = 0;
const MAX_CONCURRENT_UPLOADS = 10;

function checkAndIncrementUploadConcurrency(): void {
  if (activeUploads >= MAX_CONCURRENT_UPLOADS) {
    throw new Error(`并发上传数已达上限 (${MAX_CONCURRENT_UPLOADS})，请稍后重试`);
  }
  activeUploads++;
}

function decrementUploadConcurrency(): void {
  if (activeUploads > 0) {
    activeUploads--;
  }
}

export const serviceImplementation = {
  LaunchBrowser: async (
    call: ServerUnaryCall<LaunchBrowserRequest, SessionResponse>,
    callback: sendUnaryData<SessionResponse>
  ) => {
    try {
      // gRPC 端口本身没有鉴权：请求先过 schema（校验 + 归一），再进业务。
      // 用户数据目录、启动参数白名单、cookie 字段类型都在这一步卡死 / 修正。
      const { sessionId, userId, options } = parseLaunchBrowserRequest(call.request);
      logger.info(`收到启动浏览器请求 (sessionId: ${sessionId}, userId: ${userId ?? '-'})`);

      const launchOptions: BrowserLaunchOptions = { ...options, userId };
      // 选项摘要进日志：storageState 的 cookies、proxy 地址等敏感内容只打存在性 / 条数，不还原（见 session-options-summary.ts）
      logger.info(`转换后的浏览器选项: ${summarizeSessionOptions(launchOptions)}`);

      try {
        const result = await browserService.launchBrowser(sessionId, launchOptions);
        logger.info(`浏览器启动成功 (sessionId: ${sessionId}, port: ${result.port})`);

        // 远程浏览器会话把远端信息带给管理端（写会话行、费用按墙钟计时用）；本地会话不带这三个字段
        callback(null, {
          session_id: sessionId,
          success: true,
          browser_ws_endpoint: result.browserWSEndpoint,
          port: result.port,
          error: '',
          ...(result.remote
            ? {
                remote_provider: result.remote.provider,
                remote_session_id: result.remote.providerSessionId ?? '',
                remote_started_at_ms: result.remote.createRequestedAt,
              }
            : {}),
        });
      } catch (error: unknown) {
        const errMsg = error instanceof Error ? error.message : '启动浏览器失败';
        logger.error(`启动浏览器失败 (sessionId: ${sessionId}):`, error);

        callback({
          code: grpc.status.FAILED_PRECONDITION,
          message: errMsg,
        });
      }
    } catch (error: unknown) {
      if (error instanceof ZodError) {
        const message = formatZodIssues(error);
        logger.warn(`启动浏览器请求参数无效: ${message}`);
        callback({
          code: grpc.status.INVALID_ARGUMENT,
          message: `无效的启动浏览器请求: ${message}`,
        });
        return;
      }
      const errMsg = error instanceof Error ? error.message : '处理启动浏览器请求失败';
      logger.error('处理启动浏览器请求失败:', error);
      callback({
        code: grpc.status.INTERNAL,
        message: errMsg,
      });
    }
  },

  CloseBrowser: async (
    call: ServerUnaryCall<CloseBrowserRequest, SessionStatusUpdate>,
    callback: sendUnaryData<SessionStatusUpdate>
  ) => {
    try {
      const request = call.request;
      logger.info(`收到关闭浏览器请求:`, request);

      // gRPC 端口没有鉴权：session_id 会一路传到用户数据目录的清理逻辑，先校验
      const parsed = closeBrowserRequestSchema.safeParse(request);
      if (!parsed.success) {
        logger.warn(`关闭浏览器请求参数无效: ${formatZodIssues(parsed.error)}`);
        callback(invalidArgument('关闭浏览器请求', parsed.error));
        return;
      }
      const { session_id } = parsed.data;

      try {
        const success = await browserService.closeBrowser(session_id);
        logger.info(`浏览器关闭${success ? '成功' : '失败'} (sessionId: ${session_id})`);

        callback(null, {
          session_id,
          status: success ? 'closed' : 'error',
          error: success ? '' : '关闭浏览器失败',
          duration: 0,
        });
      } catch (error: unknown) {
        const errMsg = error instanceof Error ? error.message : '关闭浏览器失败';
        logger.error(`关闭浏览器失败 (sessionId: ${session_id}):`, error);
        callback(null, {
          session_id,
          status: 'error',
          error: errMsg,
          duration: 0,
        });
      }
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '处理关闭浏览器请求失败';
      logger.error('处理关闭浏览器请求失败:', error);
      callback({
        code: grpc.status.INTERNAL,
        message: errMsg,
      });
    }
  },

  /**
   * 提前回收空闲会话（#100）：资源紧张时由 manager 发起，关闭客户端最久没发消息的已连接会话。
   * 真正的回收逻辑在 browserService.reclaimIdleSessions（本机下限、逐个关闭、关闭前复核都在那里）。
   */
  ReclaimIdleSessions: async (
    call: ServerUnaryCall<ReclaimIdleSessionsRequest, ReclaimIdleSessionsResponse>,
    callback: sendUnaryData<ReclaimIdleSessionsResponse>
  ) => {
    const parsed = reclaimIdleSessionsRequestSchema.safeParse(call.request);
    if (!parsed.success) {
      logger.warn(`提前回收请求参数无效: ${formatZodIssues(parsed.error)}`);
      callback(invalidArgument('提前回收请求', parsed.error));
      return;
    }
    const { min_idle_ms, max_count } = parsed.data;

    try {
      const result = await browserService.reclaimIdleSessions({ minIdleMs: min_idle_ms, maxCount: max_count });
      if (result.disabled) {
        callback({
          code: grpc.status.FAILED_PRECONDITION,
          message: '本机已关闭空闲回收 (SESSION_ACTIVITY_TIMEOUT=0)',
        });
        return;
      }

      // 真回收到了才用 warn；一个都没回收是常态（管理端每条过载心跳都会问一次），用 info
      const summary =
        `提前回收空闲会话 (空闲阈值: ${result.effectiveMinIdleMs}ms, 请求阈值: ${min_idle_ms}ms, 最多: ${max_count}个, ` +
        `已回收: [${result.reclaimed.join(', ')}], 跳过: ${result.skipped})`;
      if (result.reclaimed.length > 0) {
        logger.warn(summary);
      } else {
        logger.info(summary);
      }
      callback(null, {
        reclaimed_session_ids: result.reclaimed,
        skipped: result.skipped,
      });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '提前回收空闲会话失败';
      logger.error(`提前回收空闲会话失败 (请求阈值: ${min_idle_ms}ms, 最多: ${max_count}个):`, error);
      callback({
        code: grpc.status.INTERNAL,
        message: errMsg,
      });
    }
  },

  /**
   * 存储统计上报（B-09）：manager 拉取本机各用户的磁盘占用。
   * 目录扫描在 storage-usage.service（真实文件系统），这里只做编排。
   */
  ReportUserStorageUsage: async (
    call: ServerUnaryCall<ReportUserStorageUsageRequest, ReportUserStorageUsageResponse>,
    callback: sendUnaryData<ReportUserStorageUsageResponse>
  ) => {
    void call;
    try {
      const { reportUserStorageUsage } = await import('../services/storage-usage.service.js');
      const report = await reportUserStorageUsage();
      logger.info(`存储统计上报完成 (${report.users.length} 个用户, 用户数据合计 ${report.totalUserDataSize} 字节)`);
      callback(null, {
        users: report.users.map((user) => ({
          user_id: user.userId,
          sessions_size: user.sessionsSize,
          shared_size: user.sharedSize,
          sessions_count: user.sessionsCount,
          shared_last_modified_ms: user.sharedLastModifiedMs,
        })),
        total_user_data_size: report.totalUserDataSize,
      });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '存储统计上报失败';
      logger.error('存储统计上报失败:', error);
      callback({
        code: grpc.status.INTERNAL,
        message: errMsg,
      });
    }
  },

  /**
   * 清理用户数据（B-09）：manager 下发，本机逐用户删除会话 / 共享目录。
   * type 含 sessions 时跳过有进行中会话的用户并回传（activeSkipped 的来源）。
   */
  CleanupUserData: async (
    call: ServerUnaryCall<CleanupUserDataRequest, CleanupUserDataResponse>,
    callback: sendUnaryData<CleanupUserDataResponse>
  ) => {
    const parsed = cleanupUserDataRequestSchema.safeParse(call.request);
    if (!parsed.success) {
      logger.warn(`清理用户数据请求参数无效: ${formatZodIssues(parsed.error)}`);
      callback(invalidArgument('清理用户数据请求', parsed.error));
      return;
    }
    const { user_ids, type, older_than_days } = parsed.data;

    try {
      const { cleanupUserData } = await import('../services/storage-usage.service.js');
      const result = await cleanupUserData({
        // 空数组 = 所有用户
        userIds: user_ids.length > 0 ? user_ids : undefined,
        type,
        olderThanDays: older_than_days > 0 ? older_than_days : undefined,
        activeSessionDirs: browserService.getActiveUserDataDirs(),
      });
      logger.info(
        `清理用户数据完成 (type: ${type}, 释放: ${result.freedSpace} 字节, 删除: ${result.deletedCount} 个目录, 跳过: ${result.skippedUserIds.length} 个有进行中会话的用户)`
      );
      callback(null, {
        freed_space: result.freedSpace,
        deleted_count: result.deletedCount,
        skipped_user_ids: result.skippedUserIds,
        details: result.details.map((detail) => ({
          user_id: detail.userId,
          freed_space: detail.freedSpace,
          deleted: detail.deleted,
        })),
      });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '清理用户数据失败';
      logger.error('清理用户数据失败:', error);
      callback({
        code: grpc.status.INTERNAL,
        message: errMsg,
      });
    }
  },

  GetMachineStatus: async (
    call: ServerUnaryCall<MachineStatusRequest, MachineStatusResponse>,
    callback: sendUnaryData<MachineStatusResponse>
  ) => {
    const { getServerConfig } = await import('./index.js');
    try {
      const request = call.request;
      logger.info(`收到获取机器状态请求:`, request);

      const cpuUsage = getCpuUsage();
      const serverConfig = getServerConfig();

      callback(null, {
        machine_id: serverConfig.machineId,
        online: true,
        cpu_usage: cpuUsage,
        memory_usage: ((os.totalmem() - os.freemem()) / os.totalmem()) * 100,
        active_sessions: browserService.getActiveSessions(),
        max_sessions: serverConfig.maxSessions,
        timestamp: Date.now(),
      });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '处理获取机器状态请求失败';
      logger.error('处理获取机器状态请求失败:', error);
      callback({
        code: grpc.status.INTERNAL,
        message: errMsg,
      });
    }
  },

  Register: async (
    call: ServerUnaryCall<RegisterRequest, RegisterResponse>,
    callback: sendUnaryData<RegisterResponse>
  ) => {
    try {
      const request = call.request;
      logger.info('收到机器注册请求:', request);

      callback(null, {
        success: true,
        message: '注册成功',
      });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '处理机器注册请求失败';
      logger.error('处理机器注册请求失败:', error);
      callback({
        code: grpc.status.INTERNAL,
        message: errMsg,
      });
    }
  },

  Connect: (call: ServerDuplexStream<MachineMessage, ManagerMessage>) => {
    try {
      logger.info('收到新的 Connect 请求');

      call.on('data', (message: MachineMessage) => {
        logger.info('收到消息:', message);

        call.write({
          heartbeat_request: {
            timestamp: Date.now(),
          },
        });
      });

      call.on('end', () => {
        logger.info('连接结束');
        call.end();
      });

      call.on('error', (error: unknown) => {
        logger.error('连接错误:', error);
        call.end();
      });
    } catch (error: unknown) {
      logger.error('处理 Connect 请求失败:', error);
      call.end();
    }
  },

  TransferFile: async (
    call: ServerUnaryCall<TransferFileRequest, TransferFileResponse>,
    callback: sendUnaryData<TransferFileResponse>
  ) => {
    // 先校验再占并发名额：非法请求不该挤占正常上传的配额
    const parsed = transferFileRequestSchema.safeParse(call.request);
    if (!parsed.success) {
      logger.warn(`文件传输请求参数无效: ${formatZodIssues(parsed.error)}`);
      callback(invalidArgument('文件传输请求', parsed.error));
      return;
    }
    checkAndIncrementUploadConcurrency();
    try {
      const { session_id, filename, data } = parsed.data;
      const { fileService } = await import('../services/file.service.js');
      const { filePath: machineFilePath, originalName } = await fileService.storeFile(session_id, filename, data);
      callback(null, {
        success: true,
        error: '',
        machine_file_path: machineFilePath,
        filename: originalName,
        size: data.length,
      });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '文件传输失败';
      logger.error('文件传输失败:', error);
      callback(null, { success: false, error: errMsg, machine_file_path: '', filename: '', size: 0 });
    } finally {
      decrementUploadConcurrency();
    }
  },

  DownloadAndInjectFile: async (
    call: ServerUnaryCall<DownloadAndInjectFileRequest, FileInjectResponse>,
    callback: sendUnaryData<FileInjectResponse>
  ) => {
    const parsed = downloadAndInjectFileRequestSchema.safeParse(call.request);
    if (!parsed.success) {
      logger.warn(`下载并注入请求参数无效: ${formatZodIssues(parsed.error)}`);
      callback(invalidArgument('下载并注入请求', parsed.error));
      return;
    }
    checkAndIncrementUploadConcurrency();
    try {
      const { session_id, url, selector, frame_selector, filename, download_timeout } = parsed.data;
      const { fileService } = await import('../services/file.service.js');
      const { browserInjectService } = await import('../services/browser-inject.service.js');
      const { filePath, size } = await fileService.downloadFromUrl(session_id, url, {
        filename: filename || undefined,
        timeout: download_timeout || undefined,
      });
      const result = await browserInjectService.injectFile({
        sessionId: session_id,
        filePath,
        selector,
        frameSelector: frame_selector || undefined,
      });
      callback(null, {
        success: result.success,
        error: result.error || '',
        machine_file_path: filePath,
        filename: filename || '',
        size,
      });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '下载并注入文件失败';
      logger.error('下载并注入文件失败:', error);
      callback(null, { success: false, error: errMsg, machine_file_path: '', filename: '', size: 0 });
    } finally {
      decrementUploadConcurrency();
    }
  },

  InjectFile: async (
    call: ServerUnaryCall<InjectFileRequest, FileInjectResponse>,
    callback: sendUnaryData<FileInjectResponse>
  ) => {
    // machine_file_path 只允许落在 machine 的临时目录内，否则等于开放任意文件读取。
    // 两个根目录都要放行：TransferFile / DownloadAndInjectFile 落盘用的是 fileService 的目录
    // （跟着 DATA_DIR 走；默认实例在 DATA_DIR 位于工作目录内时是相对的 data/temp，否则是 `${DATA_DIR}/temp` 的绝对路径），
    // 这里再带上配置里的 tempDir 和相对 cwd 的 data/temp（升级前上传、还没过期的旧文件）。
    const { CONFIG } = await import('../config.js');
    const parsed = createInjectFileRequestSchema([CONFIG.tempDir, path.resolve('data', 'temp')]).safeParse(
      call.request
    );
    if (!parsed.success) {
      logger.warn(`文件注入请求参数无效: ${formatZodIssues(parsed.error)}`);
      callback(invalidArgument('文件注入请求', parsed.error));
      return;
    }
    // 响应里回显调用方传来的原路径（可能是相对路径），不要换成解析后的绝对路径
    const { machine_file_path: rawMachineFilePath } = call.request;
    try {
      const { session_id, machine_file_path, selector, frame_selector } = parsed.data;
      const { browserInjectService } = await import('../services/browser-inject.service.js');
      const result = await browserInjectService.injectFile({
        sessionId: session_id,
        filePath: machine_file_path,
        selector,
        frameSelector: frame_selector || undefined,
      });
      callback(null, {
        success: result.success,
        error: result.error || '',
        machine_file_path: rawMachineFilePath,
        filename: '',
        size: 0,
      });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : '文件注入失败';
      logger.error('文件注入失败:', error);
      callback(null, { success: false, error: errMsg, machine_file_path: '', filename: '', size: 0 });
    }
  },
};
