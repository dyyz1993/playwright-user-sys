import * as stream from 'stream';
import * as http from 'http';
import * as url from 'url';
import jwt from 'jsonwebtoken';
import httpProxy from 'http-proxy';
import { ZodError } from 'zod';
import { UserModel } from '../models/user.model.js';
import { SessionModel } from '../models/session/index.js';
import { logger } from '@shared/utils/logger.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import { createBrowserSession, handleSessionDisconnect } from './session.service.js';
import { memoryStore } from './memory-store.service.js';
import { SessionStatus } from '@shared/types/index.js';
import { startHeartbeat, WS_HEARTBEAT_TIMEOUT_MS } from './ws-heartbeat.js';
import { wsConnectQuerySchema, existingSessionQuerySchema } from './websocket-proxy/validation.js';
import { shortId, getJwtSecret, extractTokenFromHeaderOrCookie } from './websocket-proxy/utils.js';
import { ConnectionManager } from './websocket-proxy/connection-manager.js';
import { validateOrigin } from './websocket-proxy/origin-validator.js';
import { handleViewerWebSocketProxy } from './websocket-proxy/viewer-bridge.js';
import { rejectUpgrade, rejectSessionEnded } from './websocket-proxy/error-handler.js';
import { summarizeSessionOptions } from '../utils/session-options-summary.js';
import {
  classifySessionEnd,
  redactUrl,
  SESSION_ENDED_KIND,
  type SessionEndVerdict,
} from '@shared/utils/session-ended.js';
import { getDisconnectionTimeoutMs } from '../config/env.js';
import { getCapacityRetryAfterMs, toRetryAfterSeconds } from '../utils/response.js';

export class NativeWebSocketProxyService {
  private proxy: httpProxy;
  private server: http.Server;
  private connectionManager: ConnectionManager;
  private upgradeHandler: ((request: http.IncomingMessage, socket: stream.Duplex, head: Buffer) => void) | null = null;

  get activeConnections(): Set<string> {
    return this.connectionManager.getActiveSet();
  }

  constructor(server: http.Server) {
    if (!server) {
      logger.error('无法初始化WebSocket服务：HTTP服务器未提供');
      throw new Error('HTTP服务器未提供');
    }

    this.server = server;
    this.connectionManager = new ConnectionManager();
    logger.info('正在初始化原生WebSocket代理服务...');

    this.proxy = httpProxy.createProxyServer({
      ws: true,
      timeout: 60000,
      proxyTimeout: 60000,
      ignorePath: true,
    });

    this.proxy.on('error', (err: Error, req: http.IncomingMessage, socket: unknown) => {
      const sessionId = (req as { sessionId?: string }).sessionId || '未知';
      logger.error(`WebSocket代理错误 (sessionId: ${sessionId}):`, err);

      this.cleanupConnection(sessionId);

      const sock = socket as stream.Duplex | undefined;
      if (sock && !sock.destroyed) {
        try {
          if (sock.writable) {
            sock.end();
          }
        } catch (socketError: unknown) {
          logger.error(`关闭socket失败 (sessionId: ${sessionId}):`, socketError);
        }
      }
    });

    logger.info('HTTP代理实例已创建');

    this.upgradeHandler = (request, socket, head) => {
      if (process.env.NODE_ENV !== 'production') {
        // 查询串里有 apiKey / token，写日志前打码（issue #108）
        logger.info(`收到HTTP升级请求: ${redactUrl(request.url)}`);
      }

      if (!validateOrigin(request.headers.origin, socket, request)) {
        return;
      }

      try {
        const pathname = url.parse(request.url || '').pathname;

        if (pathname === '/ws/connect') {
          logger.info(`处理WebSocket升级请求: ${redactUrl(request.url)}`);
          this.handleWebSocketUpgrade(request, socket, head).catch((error) => {
            logger.error('处理WebSocket升级请求失败:', error);
            try {
              if (!socket.destroyed && socket.writable) {
                socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
                socket.destroy();
              }
            } catch (socketError: unknown) {
              logger.error('关闭socket失败:', socketError);
            }
          });
        } else if (
          pathname &&
          pathname.startsWith('/ws/') &&
          (pathname.endsWith('/stream') || pathname.endsWith('/events'))
        ) {
          const pathParts = pathname.split('/');
          const sessionIdFromPath = pathParts[2];
          if (sessionIdFromPath) {
            logger.info(`处理Viewer WebSocket升级请求: ${pathname} (sessionId: ${sessionIdFromPath})`);
            handleViewerWebSocketProxy(request, socket, head, sessionIdFromPath, pathname).catch((error) => {
              logger.error(`Viewer WebSocket代理失败 (sessionId: ${sessionIdFromPath}):`, error);
              try {
                if (!socket.destroyed && socket.writable) {
                  socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
                  socket.destroy();
                }
              } catch (socketError: unknown) {
                logger.error('关闭socket失败:', socketError);
              }
            });
          }
        }
      } catch (error: unknown) {
        logger.error('处理HTTP升级请求失败:', error);
        try {
          if (!socket.destroyed && socket.writable) {
            socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
            socket.destroy();
          }
        } catch (socketError: unknown) {
          logger.error('关闭socket失败:', socketError);
        }
      }
    };

    server.on('upgrade', this.upgradeHandler);

    // 这里曾经每分钟把「进入活跃集合超过 5 分钟」的连接当作陈旧连接清理掉。那个时间戳只在连接建立时写过、
    // 从不刷新，所以它量的是连接时长而不是是否失活：客户端连着并一直收发数据，到 5 分钟整会被强制断开、
    // 浏览器被关掉（静默的客户端反而没事——它们在 60 秒心跳超时时就已经只释放了计数）。
    // 连接是否还活着由每个连接自己的心跳判断（ws-heartbeat.ts），不再按年龄清理。

    logger.info('原生WebSocket代理服务已成功初始化，正在监听upgrade事件');
  }

  private async handleWebSocketUpgrade(
    request: http.IncomingMessage,
    socket: stream.Duplex,
    head: Buffer
  ): Promise<void> {
    const connId = shortId();
    const parsedUrl = url.parse(request.url || '', true);
    const queryParams = parsedUrl.query;
    const sessionIdParam = queryParams.sessionId as string | undefined;
    const headerApiKey = request.headers['x-api-key'] as string | undefined;
    const apiKeyParam = headerApiKey || (queryParams.apiKey as string | undefined);

    if (sessionIdParam) {
      if (apiKeyParam) {
        await this.handleExistingSessionProxy(request, socket, head, sessionIdParam, queryParams, connId, apiKeyParam);
      } else {
        await this.handleExistingSessionProxy(request, socket, head, sessionIdParam, queryParams, connId);
      }
    } else if (apiKeyParam) {
      await this.handleNewSessionProxy(request, socket, head, queryParams, connId);
    } else {
      logger.error('WebSocket连接缺少 sessionId 或 apiKey 参数', { connectionId: connId });
      rejectUpgrade(socket, 400, 'Missing sessionId or apiKey');
    }
  }

  private async handleExistingSessionProxy(
    request: http.IncomingMessage,
    socket: stream.Duplex,
    head: Buffer,
    sessionId: string,
    queryParams: Record<string, unknown>,
    connId: string,
    apiKey?: string
  ): Promise<void> {
    const cid = { connectionId: connId, sessionId };
    try {
      const { token: queryToken } = existingSessionQuerySchema.parse(queryParams);

      let userId: number;

      if (apiKey) {
        const apiUser = await UserModel.findByApiKey(apiKey);
        if (!apiUser || apiUser.status !== 'active') {
          logger.error(`已有会话代理API Key验证失败`, cid);
          rejectUpgrade(socket, 401, 'Invalid API Key');
          return;
        }
        userId = apiUser.id;
      } else {
        const token: string | null = queryToken || extractTokenFromHeaderOrCookie(request);

        if (!token) {
          logger.error(`已有会话代理缺少认证信息`, cid);
          rejectUpgrade(socket, 401, 'Missing authentication');
          return;
        }

        const jwtSecret = getJwtSecret();

        let decoded: { id: number; role: string };
        try {
          decoded = jwt.verify(token, jwtSecret) as { id: number; role: string };
        } catch {
          logger.error(`已有会话代理JWT验证失败`, cid);
          rejectUpgrade(socket, 401, 'Invalid token');
          return;
        }

        const user = await UserModel.findById(decoded.id);
        if (!user) {
          rejectUpgrade(socket, 401, 'User not found');
          return;
        }
        userId = user.id;
      }

      const session = await SessionModel.findById(sessionId);
      if (!session) {
        // 库里没有 = 这个会话已经不存在了。可预期的常态，不是错误；回 410 让客户端别再重连
        logger.warn(`已有会话代理：会话不存在，拒绝重连`, cid);
        rejectSessionEnded(socket, { kind: SESSION_ENDED_KIND.NOT_FOUND, sessionId });
        return;
      }

      if (session.user_id !== userId) {
        logger.error(`已有会话代理：会话不属于当前用户`, cid);
        rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }

      // 会话明确已结束（expired / error / completed，或 disconnected 且已过保活期）：不转发，直接 410，
      // 带上终态和原因。拿不准一律转发——`disconnected` 在保活期内重连回同一个会话是正常用法，
      // 浏览器在不在只有机器端知道，让它去判（它回的 410 由 http-proxy 原样传给客户端）。
      const ended = this.classifyEnded(session);
      if (ended) {
        logger.warn(`已有会话代理：会话已结束，拒绝重连`, { ...cid, status: ended.status });
        rejectSessionEnded(socket, {
          kind: SESSION_ENDED_KIND.ENDED,
          sessionId,
          status: ended.status,
          reason: session.error_message || undefined,
        });
        return;
      }

      const machineId = session.machine_id;
      if (!machineId) {
        rejectUpgrade(socket, 500, 'No machine assigned');
        return;
      }

      const machineInfo = memoryStore.getMachine(machineId);
      if (!machineInfo) {
        rejectUpgrade(socket, 503, 'Machine not found');
        return;
      }

      const machineIp = machineInfo.ip;
      const proxyPort = machineInfo.proxy_port;
      const targetUrl = `ws://${machineIp}:${proxyPort}?sessionId=${sessionId}`;

      logger.info(`已有会话代理: machineId=${machineId}, target=${targetUrl}`, cid);

      (request as { sessionId?: string }).sessionId = sessionId;

      if (this.connectionManager.isAtCapacity()) {
        logger.error(
          `WebSocket连接数已达上限 (${this.connectionManager.getActiveConnectionCount()}/${this.connectionManager.maxConnections})`,
          cid
        );
        rejectUpgrade(socket, 503, 'Max connections reached');
        return;
      }

      this.connectionManager.add(sessionId);

      const releaseSlotOnly = (reason: string) => this.releaseSlotOnly(sessionId, connId, reason);

      const hbHandle = startHeartbeat(socket, sessionId, () => {
        releaseSlotOnly(`客户端 ${WS_HEARTBEAT_TIMEOUT_MS / 1000} 秒没有发来数据（socket 未关闭）`);
      });
      this.connectionManager.setHeartbeat(sessionId, hbHandle);

      const cleanupHandler = () => {
        releaseSlotOnly('客户端连接已结束');
      };

      socket.on('close', () => {
        logger.info(`客户端WebSocket连接关闭`, cid);
        cleanupHandler();
      });

      socket.on('error', (err: Error) => {
        logger.error(`客户端WebSocket连接错误:`, { ...cid, error: err.message });
      });

      this.proxy.ws(request, socket, head, { target: targetUrl }, (err: Error) => {
        if (err) {
          logger.error(`代理WebSocket连接失败:`, { ...cid, error: err.message });
          cleanupHandler();
        } else {
          logger.info(`WebSocket代理连接成功`, cid);
        }
      });
    } catch (error: unknown) {
      // 参数不合法是客户端的问题：回 400 并带上原因，不要混成 500
      if (error instanceof ZodError) {
        const reason = formatZodIssues(error);
        logger.warn(`已有会话代理：连接参数无效: ${reason}`, cid);
        rejectUpgrade(socket, 400, reason);
        return;
      }
      logger.error(`已有会话代理失败:`, { ...cid, error: (error as Error).message });
      rejectUpgrade(socket, 500);
    }
  }

  /**
   * 按库里的状态判断会话是否「明确已结束」。判断过程出错（或保活期配置读不到）返回 null = 没结束，
   * 调用方照旧转发：误拒一个还能用的会话，比多转发一次坏得多。
   */
  private classifyEnded(session: {
    id: string;
    status: SessionStatus;
    disconnected_at?: Date | string | null;
    end_time?: Date | string | null;
  }): SessionEndVerdict | null {
    try {
      // 结算（markDisconnected）写的是 end_time，disconnected_at 一直是空的：拿结算时间当断开时刻。
      // 两个都没有就算「没结束」，照旧转发
      const disconnectedAt = session.disconnected_at ?? session.end_time;
      const verdict = classifySessionEnd(session.status, disconnectedAt, getDisconnectionTimeoutMs());
      return verdict.ended ? verdict : null;
    } catch (error: unknown) {
      logger.warn(`已有会话代理：判断会话是否已结束出错，照旧转发`, {
        sessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * 只释放连接计数，不结算会话：「连接已结束」和「释放连接计数」是两件事。socket 关闭才是前者；
   * 心跳超时只是客户端有一阵子没发数据，socket 并没有关（它可能只是连着看），所以只释放计数、
   * 不能记成连接已结束——会话交给机器端按自己的空闲 / 断开超时处理。
   * sessionId 路径和 apiKey 路径共用（apiKey 路径以前在心跳超时时就结算会话并关浏览器，
   * 静默 60 秒的客户端会被杀掉，issue #101）。
   */
  private releaseSlotOnly(sessionId: string, connId: string, reason: string): void {
    if (!this.connectionManager.has(sessionId)) return;
    this.connectionManager.remove(sessionId);
    logger.info(`${reason}，释放连接计数，会话交给机器端超时管理`, { connectionId: connId, sessionId });
  }

  private async handleNewSessionProxy(
    request: http.IncomingMessage,
    socket: stream.Duplex,
    head: Buffer,
    queryParams: Record<string, unknown>,
    connId: string
  ): Promise<void> {
    let sessionId: string | null = null;
    const cid = () => ({ connectionId: connId, sessionId: sessionId || 'pending' });

    try {
      const headerApiKey = request.headers['x-api-key'] as string | undefined;
      if (headerApiKey) {
        (queryParams as Record<string, unknown>).apiKey = headerApiKey;
      }
      const validatedParams = wsConnectQuerySchema.parse(queryParams);
      // 连接参数进日志前过摘要：apiKey、cookies、localStorage、proxy 只打存在性 / 条数，不还原内容
      const safeParams = { ...validatedParams, apiKey: '***REDACTED***' };
      logger.info(`WebSocket连接参数: ${summarizeSessionOptions(safeParams)}`, cid());

      const user = await UserModel.findByApiKey(validatedParams.apiKey);
      if (!user) {
        logger.error('无效的API密钥', cid());
        rejectUpgrade(socket, 401);
        return;
      }

      const userId = user.id;

      const sessionOptions = {
        userAgent: validatedParams.userAgent,
        proxy: validatedParams.proxy,
        proxyBypass: validatedParams.proxyBypass,
        cookies: validatedParams.cookies,
        localStorage: validatedParams.localStorage,
        viewport:
          validatedParams.width && validatedParams.height
            ? { width: validatedParams.width, height: validatedParams.height }
            : undefined,
        sharedUserData: validatedParams.sharedUserData,
        timezone: validatedParams.timezone,
      };

      // 连接数已满要在创建会话之前判断：创建会话会选机器、启动浏览器、预扣点数，
      // 建完再拒绝的话客户端不会再来连它，这个会话就一直挂在 created 占着并发槽和预扣的点数（issue #105）
      if (this.connectionManager.isAtCapacity()) {
        logger.error(
          `WebSocket连接数已达上限 (${this.connectionManager.getActiveConnectionCount()}/${this.connectionManager.maxConnections})`,
          cid()
        );
        rejectUpgrade(socket, 503, 'Max connections reached', {
          'Retry-After': toRetryAfterSeconds(),
        });
        return;
      }

      logger.info(`为用户 ${userId} 创建浏览器会话`, cid());
      const sessionResult = await createBrowserSession(userId, sessionOptions, true);
      sessionId = sessionResult.sessionId;
      const machineId = sessionResult.machineId;
      logger.info(`会话创建成功`, cid());

      // 会话已经建好、点数已经预扣：从这里开始任何一步失败，都必须先把这个会话释放掉
      // （和 socket 关闭走同一条结算路径，见 discardCreatedSession），再拒绝客户端
      try {
        (request as { sessionId?: string }).sessionId = sessionId;

        this.connectionManager.add(sessionId);

        const originalWsEndpoint = sessionResult.browserWSEndpoint;

        const machineInfo = memoryStore.getMachine(machineId);
        if (!machineInfo) {
          throw new Error(`无法获取机器信息: ${machineId}`);
        }

        logger.info(`获取到机器真实IP: ${machineInfo.ip} (machineId: ${machineId})`, cid());

        const targetUrl =
          (sessionResult as { internalTargetUrl?: string }).internalTargetUrl || sessionResult.directUrl;

        logger.info(`原始WebSocket端点: ${originalWsEndpoint}`, cid());
        logger.info(`修正后的WebSocket端点: ${targetUrl}`, cid());
        logger.info(`使用代理转发到目标WebSocket: ${targetUrl}`, cid());

        const hbHandle = startHeartbeat(socket, sessionId, () => {
          if (!sessionId) return;
          this.releaseSlotOnly(
            sessionId,
            connId,
            `客户端 ${WS_HEARTBEAT_TIMEOUT_MS / 1000} 秒没有发来数据（socket 未关闭）`
          );
        });
        this.connectionManager.setHeartbeat(sessionId, hbHandle);

        // socket 真正关闭才结算会话（和心跳超时区分开，见 releaseSlotOnly）
        const cleanupHandler = () => {
          if (!sessionId) return;
          hbHandle.stop();
          this.connectionManager.removeHeartbeat(sessionId);
          this.cleanupConnection(sessionId, connId);
        };

        socket.on('close', () => {
          logger.info(`客户端WebSocket连接关闭`, cid());
          cleanupHandler();
        });

        socket.on('error', (err: Error) => {
          logger.error(`客户端WebSocket连接错误:`, { ...cid(), error: err.message });
        });

        this.proxy.ws(request, socket, head, { target: targetUrl }, (err: Error) => {
          if (err) {
            logger.error(`代理WebSocket连接失败:`, { ...cid(), error: err.message });
            cleanupHandler();
          } else {
            logger.info(`WebSocket代理连接成功`, cid());
          }
        });

        logger.info(`WebSocket代理转发已设置`, cid());
      } catch (error: unknown) {
        logger.error(`会话已创建但接入代理失败，释放会话:`, { ...cid(), error: (error as Error).message });
        await this.discardCreatedSession(sessionId, connId);
        // 取不到机器信息 / 连不上机器代理是上游暂时不可用：回 503 + Retry-After，不混成 500
        rejectUpgrade(socket, 503, (error as Error).message, { 'Retry-After': toRetryAfterSeconds() });
        return;
      }
    } catch (error: unknown) {
      // 参数不合法是客户端的问题：回 400 并带上原因，不要混成 500
      if (error instanceof ZodError) {
        const reason = formatZodIssues(error);
        logger.warn(`WebSocket连接参数无效: ${reason}`, cid());
        rejectUpgrade(socket, 400, reason);
        return;
      }
      logger.error('处理WebSocket连接失败:', { ...cid(), error: (error as Error).message });

      // 所有机器满员 / 都过载是暂时不可用：回 503 + Retry-After（issue #100），不混成 500
      const retryAfterMs = getCapacityRetryAfterMs(error);
      if (retryAfterMs !== null) {
        rejectUpgrade(socket, 503, (error as Error).message, { 'Retry-After': toRetryAfterSeconds(retryAfterMs) });
        return;
      }

      rejectUpgrade(socket, 500);
    }
  }

  /**
   * 释放一个「已经建好、但没能接入代理」的会话（issue #105）。
   * 和 cleanupConnection 的区别：这里不看连接计数——失败的连接可能还没登记（取不到机器信息），
   * 登记了也要先摘掉。结算走和 socket 关闭同一条路径（handleCleanupDisconnect → releaseSession：
   * 按实际时长结算、退回多扣的点数、机器并发槽减一、通知机器关浏览器），和 REST 删除会话一致。
   */
  private async discardCreatedSession(sessionId: string, connId: string): Promise<void> {
    this.connectionManager.remove(sessionId);
    logger.info(`释放未能接入代理的会话`, { connectionId: connId, sessionId });
    await this.handleCleanupDisconnect(sessionId, connId);
  }

  private cleanupConnection(sessionId: string, connId?: string): void {
    if (!sessionId || !this.connectionManager.has(sessionId)) {
      return;
    }

    logger.info(`清理WebSocket连接`, { connectionId: connId || 'unknown', sessionId });
    this.connectionManager.remove(sessionId);

    this.handleCleanupDisconnect(sessionId, connId).catch((error) => {
      logger.error(`清理会话资源失败:`, {
        connectionId: connId || 'unknown',
        sessionId,
        error: (error as Error).message,
      });
    });
  }

  private async handleCleanupDisconnect(sessionId: string, connId?: string): Promise<void> {
    const cid = { connectionId: connId || 'unknown', sessionId };
    try {
      const session = await SessionModel.findById(sessionId);

      if (session && session.user_id && session.machine_id) {
        await handleSessionDisconnect(sessionId, session.user_id, session.machine_id);
        logger.info(`会话资源已清理`, cid);
      }
    } catch (error: unknown) {
      logger.error(`清理会话资源失败:`, { ...cid, error: (error as Error).message });
    }
  }

  public getActiveConnectionCount(): number {
    return this.connectionManager.getActiveConnectionCount();
  }

  public close(): void {
    logger.info('关闭WebSocket代理服务...');

    const activeSessionIds = this.connectionManager.getAllSessionIds();

    for (const sessionId of activeSessionIds) {
      this.cleanupConnection(sessionId);
    }

    this.proxy.close();

    if (this.upgradeHandler) {
      this.server.removeListener('upgrade', this.upgradeHandler);
      this.upgradeHandler = null;
    }

    logger.info('WebSocket代理服务已关闭');
  }
}
