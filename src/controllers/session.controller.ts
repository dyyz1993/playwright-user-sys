import { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import path from 'path';
import fs from 'fs/promises';
import http from 'http';
import { SessionModel } from '../models/session/index.js';
import { UserModel } from '../models/user.model.js';
import { MachineModel } from '../models/machine.model.js';
import {
  sendSuccess,
  sendError,
  sendServiceUnavailable,
  getCapacityRetryAfterMs,
  sendCreated,
  getSafeErrorMessage,
  logAndSendError,
} from '../utils/response.js';
import { SessionStatus, SessionCreateOptions, WebhookEventType } from '@shared/types/index.js';
import { createWebhookEvent } from '../utils/webhook.js';
import {
  createSessionRequestSchema,
  injectFileRequestSchema,
  isInjectableMachineFilePath,
  uploadUrlRequestSchema,
  sessionListQuerySchema,
  apiKeyHeaderSchema,
} from '../schemas/index.js';
import { env } from '../config/env.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import {
  serializeSessionTimestamps,
  toSessionDetail,
  toCreateSessionResponse,
  toSessionReleaseDTO,
} from '@shared/mappers/index.js';
import { IdParamRoute, PaginationQueryRoute } from '@shared/types/routes.js';
import { redactLoginState } from '../utils/login-state-redaction.js';
import { logger } from '@shared/utils/logger.js';

import * as sessionService from '../services/session.service.js';
import { CloudNotAllowedError } from '../services/cloud-placement.js';
import { connectionManager } from '../services/machine-grpc/index.js';
import { screenshotWaiters, resolveScreenshotWaitTimeoutMs } from '../services/screenshot-waiter.service.js';

interface User {
  id: number;
  username: string;
  role: 'admin' | 'user';
}

// 创建会话
export async function createSession(request: FastifyRequest, reply: FastifyReply) {
  try {
    // 检查用户是否已经认证
    if (!request.user) {
      return sendError(reply, '用户未认证', 401);
    }

    const userId = request.user.id;

    // 验证并解析请求体
    // 完全依赖 Zod strict() 模式进行验证，拒绝未知字段
    let options: SessionCreateOptions = {};
    if (request.body) {
      try {
        options = createSessionRequestSchema.parse(request.body) as SessionCreateOptions;
      } catch (parseError: unknown) {
        if (parseError instanceof z.ZodError) {
          const errors = parseError.errors.map((e) => {
            if (e.code === 'unrecognized_keys') {
              return `包含未知字段: ${e.keys.join(', ')}`;
            }
            return `${e.path.join('.') || 'field'}: ${e.message}`;
          });
          return sendError(reply, '无效的请求数据: ' + errors.join(', '), 400);
        }
        return sendError(reply, '无效的请求数据', 400);
      }
    }

    try {
      // 使用共享服务创建会话
      const sessionResult = await sessionService.createBrowserSession(userId, options);

      // 构建前端 Viewer URL
      const frontendBaseUrl =
        env.VITE_FRONTEND_URL ||
        (env.PUBLIC_MANAGER_URL ? `http://${env.PUBLIC_MANAGER_URL}` : 'http://localhost:5173');
      const viewerUrl = `${frontendBaseUrl}/viewer?sessionId=${sessionResult.sessionId}`;
      request.log.info(`构建的前端 Viewer URL: ${viewerUrl}`);

      return sendCreated(
        reply,
        toCreateSessionResponse(
          sessionResult.sessionId,
          sessionResult.status,
          sessionResult.directUrl,
          viewerUrl,
          sessionResult.created_at,
          sessionResult.isCloud,
          sessionResult.cloudProvider
        )
      );
    } catch (serviceError: unknown) {
      request.log.error({ err: serviceError }, '创建会话服务错误');
      const errMsg = serviceError instanceof Error ? serviceError.message : String(serviceError);

      // cloud: true 但账号没开「允许云端」：调用方的配置问题，回 403 说明原因。
      // 先按错误类型判（错误类改成文案时会悄悄失效），字符串匹配只作兜底
      if (serviceError instanceof CloudNotAllowedError || errMsg.includes('该账号未开通云端浏览器')) {
        return sendError(reply, errMsg, 403);
      }

      if (errMsg.includes('点数不足')) {
        return sendError(reply, errMsg, 402);
      }

      if (errMsg.includes('Session limit reached')) {
        return sendError(reply, errMsg, 429);
      }

      // machine 侧 gRPC 入口把请求判为无效参数（REST 校验之后仍漏网的边界情况）：这是客户端问题，回 400
      if (errMsg.includes('无效的启动浏览器请求')) {
        return sendError(reply, errMsg, 400);
      }

      // 所有机器并发已满 / 全部过载 / 都在启动失败熔断冷却：是暂时不可用而不是服务器出错，
      // 带上可重试时间回 503（issue #100）
      const retryAfterMs = getCapacityRetryAfterMs(serviceError);
      if (retryAfterMs !== null) {
        return sendServiceUnavailable(reply, errMsg, retryAfterMs);
      }
      if (errMsg.includes('所有机器都在启动失败熔断冷却中')) {
        return sendServiceUnavailable(reply, errMsg);
      }

      return sendError(reply, '启动浏览器实例失败: ' + errMsg, 500);
    }
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
      return sendError(reply, '无效的请求数据: ' + error.errors.map((e) => e.message).join(', '), 400);
    }

    return logAndSendError(request, reply, error, '创建会话失败');
  }
}

// 获取会话信息
export async function getSession(request: FastifyRequest<IdParamRoute>, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '用户未认证', 401);
    }

    const userId = request.user.id;
    const sessionId = request.params.id;

    // 查找会话
    const session = await SessionModel.findById(sessionId);
    if (!session) {
      return sendError(reply, '未找到指定的会话记录', 404);
    }

    // 检查会话是否属于当前用户
    if (session.user_id !== userId && request.user.role !== 'admin') {
      return sendError(reply, '无权访问此会话', 403);
    }

    return sendSuccess(reply, toSessionDetail(session));
  } catch (error: unknown) {
    return logAndSendError(request, reply, error, '获取会话信息失败');
  }
}

// 获取用户的所有会话
export async function getUserSessions(request: FastifyRequest<PaginationQueryRoute>, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '用户未认证', 401);
    }

    const userId = request.user.id;
    // page/limit/sort/order 的兜底规则在 schema 里（非法值回落默认值，不报错）
    const query = sessionListQuerySchema.parse(request.query);

    // 获取用户的所有会话
    const paginatedSessions = await SessionModel.findByUserId(userId, query);

    // 返回完整的分页对象
    return sendSuccess(reply, {
      ...paginatedSessions,
      items: paginatedSessions.items.map(serializeSessionTimestamps),
    });
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
      return sendError(reply, '无效的查询参数: ' + error.errors.map((e) => e.message).join(', '), 400);
    }

    request.log.error({ err: error }, '获取用户会话失败');
    return sendError(reply, '获取会话列表失败: ' + getSafeErrorMessage(error), 500);
  }
}

// 释放会话
export async function releaseSession(request: FastifyRequest<IdParamRoute>, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '用户未认证', 401);
    }

    const userId = request.user.id;
    const sessionId = request.params.id;

    const session = await SessionModel.findById(sessionId);
    if (!session) {
      return sendError(reply, '会话不存在', 404);
    }

    if (session.user_id !== userId && request.user.role !== 'admin') {
      return sendError(reply, '无权操作此会话', 403);
    }

    const result = await sessionService.releaseSession({
      sessionId,
      userId: session.user_id,
      machineId: session.machine_id || undefined,
    });

    if (session.machine_id) {
      try {
        await connectionManager.closeBrowser(session.machine_id, sessionId);
      } catch (machineError: unknown) {
        request.log.error({ err: machineError, sessionId }, '关闭浏览器实例失败（会话已释放）');
      }
    }

    if (!result.alreadyDisconnected) {
      await createWebhookEvent(session.user_id, WebhookEventType.SESSION_DISCONNECTED, {
        session_id: sessionId,
        disconnected_at: new Date(),
      });
    }

    return sendSuccess(
      reply,
      toSessionReleaseDTO(sessionId, SessionStatus.DISCONNECTED, result.duration),
      '会话已释放'
    );
  } catch (error: unknown) {
    return logAndSendError(request, reply, error, '释放会话失败');
  }
}

// 获取所有会话（管理员）
export async function getAllSessions(request: FastifyRequest<PaginationQueryRoute>, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '用户未认证', 401);
    }

    const user = request.user as User;
    if (user.role !== 'admin') {
      return sendError(reply, '无权访问', 403);
    }

    // page/limit/sort/order 的兜底规则在 schema 里（非法值回落默认值，不报错）
    const query = sessionListQuerySchema.parse(request.query);

    // 获取所有会话
    const paginatedSessions = await SessionModel.findAll(query);

    // 返回完整的分页对象（打码与 #132 一致：管理端读接口不回传 options 里的明文登录态）
    return sendSuccess(reply, {
      ...paginatedSessions,
      items: paginatedSessions.items.map((session) => redactLoginState(serializeSessionTimestamps(session))),
    });
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
      return sendError(reply, '无效的查询参数: ' + error.errors.map((e) => e.message).join(', '), 400);
    }

    return logAndSendError(request, reply, error, '获取会话列表失败');
  }
}

// 关闭会话（管理员）
export async function closeSession(request: FastifyRequest<IdParamRoute>, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '用户未认证', 401);
    }

    const user = request.user as User;
    if (user.role !== 'admin') {
      return sendError(reply, '无权访问', 403);
    }

    const sessionId = request.params.id;

    const session = await SessionModel.findById(sessionId);
    if (!session) {
      return sendError(reply, '会话不存在', 404);
    }

    const result = await sessionService.releaseSession({
      sessionId,
      userId: session.user_id,
      machineId: session.machine_id || undefined,
      force: true,
    });

    if (session.machine_id && !result.alreadyDisconnected) {
      try {
        await connectionManager.closeBrowser(session.machine_id, sessionId);
      } catch (machineError: unknown) {
        request.log.error({ err: machineError, sessionId }, '关闭浏览器实例失败（会话已关闭）');
      }

      await createWebhookEvent(session.user_id, WebhookEventType.SESSION_DISCONNECTED, {
        session_id: sessionId,
        disconnected_at: new Date(),
      });
    }

    return sendSuccess(
      reply,
      toSessionReleaseDTO(sessionId, SessionStatus.DISCONNECTED, result.duration),
      '会话已关闭'
    );
  } catch (error: unknown) {
    return logAndSendError(request, reply, error, '关闭会话失败');
  }
}

// 获取会话截图
export async function getSessionScreenshot(request: FastifyRequest<IdParamRoute>, reply: FastifyReply) {
  try {
    const sessionId = request.params.id;

    const session = await SessionModel.findById(sessionId);
    if (!session) {
      return sendError(reply, '会话不存在', 404);
    }

    // 请求头可能是 string[]，统一按 unknown 交给 schema；缺失 / 空串都维持 401
    const apiKeyHeader = apiKeyHeaderSchema.safeParse(request.headers);
    if (!apiKeyHeader.success) {
      return sendError(reply, 'API Key 不能为空', 401);
    }
    const apiKey = apiKeyHeader.data['x-api-key'];

    const user = await UserModel.findByApiKey(apiKey);
    if (!user) {
      return sendError(reply, '无效的 API Key', 401);
    }

    if (session.user_id !== user.id) {
      return sendError(reply, '无权访问该会话', 403);
    }

    // 记下请求前的截图地址：等待结束后对比是否真的拿到了新图（只用于日志）
    const previousScreenshotUrl = session.screenshot_url ?? null;
    if (session.machine_id) {
      // 发截图请求之前先登记等待：机器回报这个会话的新截图（session_screenshot 落库成功后）会唤醒，
      // 截图失败（session_screenshot_failed）也会唤醒；「被唤醒」和「到上限」先到为准。
      // 上限分两档（resolveScreenshotWaitTimeoutMs）：remote_provider 非空 = 云端会话，链路慢、
      // 实测 12~23 秒才存下新图，用云端上限（默认 20 秒）；本地会话仍是 8 秒
      const isRemoteSession = Boolean(session.remote_provider);
      const wait = screenshotWaiters.waitFor(sessionId, resolveScreenshotWaitTimeoutMs(isRemoteSession));
      // 客户端中途断开也立刻摘掉等待者（cancel 幂等；正常返回 / 超时后 raw 'close' 再触发一次是无害空操作）
      request.raw.once('close', () => wait.cancel());
      try {
        const { connectionManager } = await import('../services/machine-grpc/index.js');
        await connectionManager.requestScreenshot(session.machine_id, sessionId);
      } catch (screenshotErr: unknown) {
        // 发请求出错（机器离线等）：立刻摘掉等待、不等了，直接返回现有的图（原先这种情况会白等 3 秒）
        wait.cancel();
        logger.warn(`触发实时截图失败 (sessionId: ${sessionId}):`, screenshotErr);
        // 非关键优化：实时截图失败不影响已有截图的返回
      }
      const waitResult = await wait.promise;
      if (waitResult === 'timeout') {
        logger.info(`等待新截图超时，返回现有截图 (sessionId: ${sessionId})`);
      }
    }

    const refreshedSession = await SessionModel.findById(sessionId);
    if (
      session.machine_id &&
      refreshedSession?.screenshot_url &&
      refreshedSession.screenshot_url !== previousScreenshotUrl
    ) {
      logger.debug(
        `截图接口等到新图 (sessionId: ${sessionId}): ${previousScreenshotUrl} -> ${refreshedSession.screenshot_url}`
      );
    }
    if (!refreshedSession?.screenshot_url) {
      return sendError(reply, '会话没有截图', 404);
    }

    const screenshotUrl = refreshedSession.screenshot_url;
    const __dirname = path.dirname(new URL(import.meta.url).pathname);
    const rootDir = path.resolve(__dirname, '../..');
    const localPath = path.join(rootDir, 'data', screenshotUrl.replace(/^\//, ''));

    try {
      await fs.access(localPath);
    } catch {
      if (refreshedSession.machine_id) {
        // 回源地址用注册时落库的机器 ip + 自报健康端口（与 gRPC 用 machine.ip:grpc_port 同一套数据）；
        // 健康端口没报过（旧机器端为 null）回落 9100。机器行没了 / 没注册 ip 时没有可信的回源地址，
        // 打 warn 跳过取图，接口照旧返回 screenshot_url（外层 404 行为不变）
        const machine = await MachineModel.findById(refreshedSession.machine_id);
        const machineBase = machine?.ip ? `http://${machine.ip}:${machine.healthPort || 9100}` : null;

        if (!machineBase) {
          logger.warn(
            `机器没有可用的截图回源地址（机器记录或 ip 缺失），跳过从 machine 取图 (sessionId: ${sessionId}, machineId: ${refreshedSession.machine_id})`
          );
        } else {
          try {
            const machineUrl = `${machineBase}${screenshotUrl}`;

            const buffer = await new Promise<Buffer>((resolve, reject) => {
              const timeout = setTimeout(() => reject(new Error('timeout')), 5000);
              http
                .get(machineUrl, (res) => {
                  clearTimeout(timeout);
                  if (res.statusCode !== 200) {
                    reject(new Error(`HTTP ${res.statusCode}`));
                    return;
                  }
                  const chunks: Buffer[] = [];
                  res.on('data', (chunk) => chunks.push(chunk));
                  res.on('end', () => resolve(Buffer.concat(chunks)));
                  res.on('error', reject);
                })
                .on('error', (err) => {
                  clearTimeout(timeout);
                  reject(err);
                });
            });

            await fs.mkdir(path.dirname(localPath), { recursive: true });
            await fs.writeFile(localPath, buffer);
            logger.info(`截图已从 machine 缓存到 manager (${buffer.length} bytes): ${localPath}`);
          } catch (cacheErr: unknown) {
            const cacheErrMsg = cacheErr instanceof Error ? cacheErr.message : String(cacheErr);
            logger.warn(`从 machine 下载截图失败: ${cacheErrMsg}`);
            // 非关键回退：下载失败后外层会返回 404
          }
        }
      }
    }

    return sendSuccess(reply, {
      screenshot_url: screenshotUrl,
    });
  } catch (error: unknown) {
    return logAndSendError(request, reply, error, '获取会话截图失败');
  }
}

export async function injectFileToSession(request: FastifyRequest<IdParamRoute>, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '用户未认证', 401);
    }

    const { id } = request.params;
    const { machineFilePath, selector, frameSelector } = injectFileRequestSchema.parse(request.body);
    const userId = request.user.id;

    if (!machineFilePath || !selector) {
      return sendError(reply, '缺少 machineFilePath 或 selector', 400);
    }

    if (!isInjectableMachineFilePath(machineFilePath)) {
      return sendError(reply, '非法文件路径', 400);
    }

    const session = await SessionModel.findById(id);
    if (!session || (session.user_id !== userId && request.user.role !== 'admin')) {
      return sendError(reply, '会话不存在', 404);
    }
    if (!session.machine_id) {
      return sendError(reply, '会话没有关联的机器', 400);
    }

    const { fileTransferService } = await import('../services/file-transfer.service.js');
    const result = await fileTransferService.injectFile(
      id,
      session.machine_id,
      machineFilePath,
      selector,
      frameSelector
    );
    return sendSuccess(reply, result, '文件注入成功');
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
      return sendError(reply, '无效的请求数据: ' + formatZodIssues(error), 400);
    }
    logger.error('文件注入失败:', error);
    return sendError(reply, getSafeErrorMessage(error) || '文件注入失败', 500);
  }
}

export async function uploadUrlToSession(request: FastifyRequest<IdParamRoute>, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '用户未认证', 401);
    }

    const { id } = request.params;
    const { url, selector, frameSelector, filename, downloadTimeout } = uploadUrlRequestSchema.parse(request.body);
    const userId = request.user.id;

    if (!url || !selector) {
      return sendError(reply, '缺少 url 或 selector', 400);
    }

    try {
      const parsedUrl = new URL(url);
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        return sendError(reply, '只支持 http/https 协议', 400);
      }
      const hostname = parsedUrl.hostname.toLowerCase();
      const blockedHosts = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '169.254.169.254', '[::]', '::'];
      if (blockedHosts.includes(hostname)) {
        return sendError(reply, '不允许下载内网地址', 400);
      }
      if (hostname.endsWith('.internal') || hostname.endsWith('.local')) {
        return sendError(reply, '不允许下载内网地址', 400);
      }
      const ipv4Parts = hostname.split('.');
      if (ipv4Parts.length === 4) {
        const octets = ipv4Parts.map(Number);
        if (octets.every((n) => !isNaN(n) && n >= 0 && n <= 255)) {
          const isPrivate =
            octets[0] === 10 ||
            (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
            (octets[0] === 192 && octets[1] === 168) ||
            (octets[0] === 169 && octets[1] === 254) ||
            octets[0] === 127 ||
            octets[0] === 0;
          if (isPrivate) {
            return sendError(reply, '不允许下载内网地址', 400);
          }
        }
      }
      if (hostname.includes(':')) {
        const isPrivateV6 =
          hostname.startsWith('fc') ||
          hostname.startsWith('fd') ||
          hostname.startsWith('fe80') ||
          hostname.startsWith('::ffff:') ||
          hostname.startsWith('[::ffff:');
        if (isPrivateV6) {
          return sendError(reply, '不允许下载内网地址', 400);
        }
      }
    } catch {
      return sendError(reply, '无效的 URL', 400);
    }

    const session = await SessionModel.findById(id);
    if (!session || (session.user_id !== userId && request.user.role !== 'admin')) {
      return sendError(reply, '会话不存在', 404);
    }
    if (!session.machine_id) {
      return sendError(reply, '会话没有关联的机器', 400);
    }

    const { fileTransferService } = await import('../services/file-transfer.service.js');
    const result = await fileTransferService.downloadAndInject(id, session.machine_id, url, selector, {
      frameSelector,
      filename,
      timeout: downloadTimeout,
    });
    return sendSuccess(reply, result, 'URL 文件下载并注入成功');
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
      return sendError(reply, '无效的请求数据: ' + formatZodIssues(error), 400);
    }
    logger.error('URL 文件注入失败:', error);
    return sendError(reply, getSafeErrorMessage(error) || 'URL 文件注入失败', 500);
  }
}

export default {
  createSession,
  getSession,
  getUserSessions,
  releaseSession,
  getAllSessions,
  closeSession,
  getSessionScreenshot,
  injectFileToSession,
  uploadUrlToSession,
};
