import { createServer, Server, IncomingMessage, ServerResponse } from 'http';
import httpProxy from 'http-proxy';
import { Socket } from 'net';
import { MachineConfig } from './config.js';
import { sessionManager } from './browser.service.js';
import { logger } from '@shared/utils/logger.js';
import { SESSION_ID_PATTERN } from './schemas/file.schema.js';

// !! 导入新的处理器函数 !!
import { handleEventsConnection } from './session_handlers/events.handler.js';
import { handleStreamConnection } from './session_handlers/stream.handler.js';

// !! 导入 WebSocketServer 和 WebSocket !!
import { WebSocketServer, WebSocket } from 'ws';
import { DataFrameCounter } from './ws-frame-classifier.js';
import { sessionEndedThrottle } from './session-ended-throttle.js';
import { getRemoteBrowserRuntime } from './remote-browser/config.js';
import {
  SESSION_ENDED_KIND,
  buildSessionEndedResponse,
  formatHttpResponse,
  redactUrl,
} from '@shared/utils/session-ended.js';
import type { SessionEndedResponse } from '@shared/utils/session-ended.js';

/**
 * 代理服务
 * 负责处理 HTTP 和 WebSocket 请求，并将它们转发到相应的浏览器实例
 */
export class ProxyService {
  private server: Server;
  private proxy: httpProxy;
  // !! 添加 wss 实例变量 !!
  private wss: WebSocketServer;
  private config: MachineConfig;

  constructor(config: MachineConfig) {
    this.config = config;

    // 创建 HTTP 代理
    this.proxy = httpProxy.createProxyServer({
      ws: true,
      xfwd: true,
      changeOrigin: true,
    });

    // 创建 HTTP 服务器
    this.server = createServer(this.handleHttpRequest.bind(this));

    // !! 创建 WebSocket 服务器实例，但不监听端口 !!
    // 我们将使用 HTTP 服务器的 'upgrade' 事件来处理连接
    this.wss = new WebSocketServer({ noServer: true });

    // 处理 WebSocket 连接
    this.server.on('upgrade', this.handleWebSocketUpgrade.bind(this));

    // 处理代理错误
    this.proxy.on('error', ((err: Error, req: IncomingMessage, res: ServerResponse | Socket) => {
      logger.error('代理错误:', err);

      try {
        if (req && req.url) {
          const urlObj = new URL(req.url, `http://${req.headers?.host || 'localhost'}`);
          const sessionId = urlObj.searchParams.get('sessionId');

          if (sessionId) {
            logger.info(`代理错误，尝试处理断开连接 (sessionId: ${sessionId})`);
            sessionManager.handleDisconnection(sessionId);
          }
        }
      } catch (error: unknown) {
        logger.error('从请求中提取 sessionId 失败:', error);
      }

      if (res && 'writeHead' in res && typeof res.writeHead === 'function') {
        (res as ServerResponse).writeHead(500);
        (res as ServerResponse).end('Proxy Error');
      } else if (res && typeof res.destroy === 'function') {
        res.destroy();
      }
    }) as httpProxy.ErrorCallback);
  }

  /**
   * 启动代理服务器
   */
  start(): void {
    this.server.listen(this.config.proxyPort, '0.0.0.0', () => {
      logger.info(`代理服务器运行在端口 ${this.config.proxyPort}`);
    });
  }

  /**
   * 停止代理服务器
   */
  stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      // 关闭 WebSocketServer 以释放资源
      try {
        this.wss.close();
      } catch (wssErr: unknown) {
        logger.warn('关闭 WebSocketServer 时出错:', wssErr);
      }

      this.server.close((err) => {
        if (err) {
          logger.error('关闭代理服务器失败:', err);
          reject(err);
        } else {
          logger.info('代理服务器已关闭');
          resolve();
        }
      });
    });
  }

  /**
   * 处理 HTTP 请求
   */
  private handleHttpRequest(req: IncomingMessage, res: ServerResponse): void {
    try {
      logger.info(`收到 HTTP 请求: ${redactUrl(req.url)}`);

      // 解析 URL 中的 sessionId
      const url = new URL(req.url || '', `http://${req.headers.host}`);
      const sessionId = url.searchParams.get('sessionId');

      logger.info(`解析到 sessionId: ${sessionId}`);

      if (!sessionId) {
        logger.error('缺少 sessionId 参数');
        res.writeHead(400);
        res.end('Missing sessionId parameter');
        return;
      }

      // 获取会话端口
      const port = sessionManager.getPort(sessionId);
      logger.info(`获取到端口: ${port}`);

      if (!port) {
        logger.error(`会话不存在: ${sessionId}`);
        res.writeHead(404);
        res.end('Session not found');
        return;
      }

      // 转发请求
      const target = `http://localhost:${port}`;
      logger.info(`转发 HTTP 请求到: ${target}`);

      this.proxy.web(req, res, { target }, (err: Error) => {
        logger.error('代理请求失败:', err);
        res.writeHead(500);
        res.end('Proxy error');
      });
    } catch (error: unknown) {
      logger.error('处理 HTTP 请求失败:', error);
      res.writeHead(500);
      res.end('Internal Server Error');
    }
  }

  /** 握手阶段把一条完整的 HTTP 响应写回客户端并关闭连接 */
  private writeUpgradeResponse(socket: Socket, response: SessionEndedResponse): void {
    try {
      socket.end(formatHttpResponse(response));
    } catch (error: unknown) {
      logger.warn(`拒绝 WebSocket 升级请求时写响应失败:`, error);
      socket.destroy();
    }
  }

  /**
   * 处理 WebSocket 连接升级请求
   */
  private handleWebSocketUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): void {
    let sessionId: string | null = null;

    try {
      // 查询串里可能带凭证类参数，写日志前打码（issue #108）
      const url = new URL(req.url || '', `http://${req.headers.host}`);
      const pathname = url.pathname;

      // 优先从查询参数获取 sessionId
      sessionId = url.searchParams.get('sessionId');

      // 如果查询参数中没有，尝试从路径中提取
      if (!sessionId && pathname.startsWith('/ws/')) {
        const pathSegments = pathname.split('/');
        // 预期路径格式: ['', 'ws', '<sessionId>', 'events|stream|...']
        if (pathSegments.length >= 3 && pathSegments[2]) {
          sessionId = pathSegments[2];
          logger.info(`从路径中提取到 sessionId: ${sessionId}`);
        }
      }

      if (!sessionId) {
        logger.error(`无法确定 sessionId (查询参数或路径中均未找到)，pathname: ${redactUrl(pathname)}`);
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      // sessionId 会被 path.join(tempDir, sessionId) 用到（上传、注入文件），格式不对直接拒绝
      if (!SESSION_ID_PATTERN.test(sessionId)) {
        logger.error(`sessionId 格式非法: ${JSON.stringify(sessionId)}`);
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      // !! 路径路由 !!
      if (pathname.startsWith('/ws/') && pathname.endsWith('/events')) {
        logger.info(`路由到 Events Handler (sessionId: ${sessionId})`);
        this.wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
          handleEventsConnection(ws, sessionId!); // 交给处理器
        });
        return; // !! 处理 /events 后返回 !!
      } else if (pathname.startsWith('/ws/') && pathname.endsWith('/stream')) {
        logger.info(`路由到 Stream Handler (sessionId: ${sessionId})`);
        this.wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
          handleStreamConnection(ws, sessionId!); // 交给处理器
        });
        return; // !! 处理 /stream 后返回 !!
      }

      // !! Fallback: 路径不匹配，执行原始代理逻辑 !!
      // 先查会话是否还在 Map 里：不在（已释放 / 被回收 / 机器端重启过）说明接入不可能成功，
      // 在握手阶段就拒绝，回 410 Gone + 结构化原因（X-Session-Ended 头 + JSON 正文）：
      // 410 的语义是「资源已永久消失、不要重试」，通用客户端不认识我们的私有格式也不会重试；
      // 以前是回 404 并记 ERROR，客户端分不清「还没准备好」和「已经没了」，于是每分钟重连一次（issue #108）。
      const session = sessionManager.getSession(sessionId);
      let target: string;
      // ServerOptions 没有 headers 字段（运行时 http-proxy 支持，common.js setupOutgoing 会把它并进出站头），
      // 本地类型补上，传给 proxy.ws 时断言回 ServerOptions
      type CdpProxyWsOptions = httpProxy.ServerOptions & { headers?: Record<string, string> };
      const proxyOptions: CdpProxyWsOptions = { ws: true };

      if (session?.remote?.upstreamWs) {
        // 远程浏览器会话（PR-1）：上游是 provider 返回的 wss 地址，透传时带上 provider 要求的头
        // （cloudflare 要 Authorization: Bearer）。凭证只进请求头，不进日志
        target = session.remote.upstreamWs;
        const remoteHeaders = getRemoteBrowserRuntime()?.findProvider(session.remote.provider)?.connectionHeaders?.();
        if (remoteHeaders) {
          proxyOptions.headers = remoteHeaders;
        }
        proxyOptions.secure = true; // wss 上游按默认策略校验证书
        // 厂商地址原样发出，不拼客户端请求的路径和查询串：http-proxy 的默认规则是
        // 「目标路径 + 客户端请求的路径和查询串」（common.setupOutgoing → urlJoin），
        // 厂商地址自带查询串（token、keepAlive）时会把客户端的 /?sessionId=… 接进
        // 厂商查询串里，拼出畸形请求行；实测这种连接一断开，厂商会把该会话的
        // 其它连接一起重置（会话直接消失）。ignorePath=true 时请求行就是 target.path。
        proxyOptions.ignorePath = true;
        logger.info(
          `收到 WebSocket 升级请求，转发到远程上游 (sessionId: ${sessionId}, provider: ${session.remote.provider})`
        );
      } else {
        const port = sessionManager.getPort(sessionId);
        const path = sessionManager.getPath(sessionId);

        // 会话不存在（Map 里查不到）或缺本机 CDP 路径信息：接入不可能成功，同样回 410
        if (!session || !port || path === null) {
          if (sessionEndedThrottle.record(sessionId)) {
            logger.warn(
              `CDP 代理拒绝：会话 ${sessionId} 不存在或已结束，已回 410（之后 60 秒内的重连只计数，客户端应停止重连、重新创建会话）`
            );
          }
          // 用 end 而不是 write + destroy：destroy 可能还没把正文发出去就把连接断了
          this.writeUpgradeResponse(
            socket,
            buildSessionEndedResponse({ kind: SESSION_ENDED_KIND.NOT_FOUND, sessionId })
          );
          return;
        }

        logger.info(`收到 WebSocket 升级请求: ${redactUrl(req.url)}，执行默认 CDP 代理 (sessionId: ${sessionId})`);
        logger.info(`获取到端口: ${port}, 路径: ${path} 用于 CDP 代理`);
        target = `ws://localhost:${port}${path}`;
      }

      // !! 为 CDP 代理连接设置活动监控：客户端往浏览器发了数据帧才算「在用」 !!
      // 以前这里有一个每秒无条件刷新活动时间的定时器，连着但一直不发消息的会话永远不会被空闲回收（#99）
      logger.info(`为 CDP 代理连接设置活动监控 (sessionId: ${sessionId})`);
      sessionManager.handleConnection(sessionId); // 通知连接

      // upgrade 的 head 是握手之后紧跟的第一段字节，先喂给计数器，后面的块才能按帧边界解析
      const frameCounter = new DataFrameCounter();
      if (head.length > 0) {
        frameCounter.push(head);
      }

      // 每条连接自己的监听引用。断开时只摘自己挂的这几个，**绝不动 socket 上别人的监听**：
      // 旧写法 removeAllListeners('error') 把 http-proxy 挂的监听也一并摘掉，客户端断开后
      // 上游（本地浏览器 / 云端厂商）还有画面帧、CDP 事件在途，往已断开的客户端 socket
      // 写入失败 emit 'error'（EPIPE）→ 没有任何监听 → uncaughtException → process.exit(1)，
      // 这台机器上所有会话都没了（真实网关事故，客户端被强杀约 200ms 后进程崩溃）。
      let settled = false;
      const onClientClose = () => {
        settle(`用户 WebSocket (CDP 代理) 连接已关闭 (sessionId: ${sessionId})`);
      };
      const onClientEnd = () => {
        settle(`用户 WebSocket (CDP 代理) 连接结束 (sessionId: ${sessionId})`);
      };
      const onClientError = (error: Error) => {
        logger.error(`用户 WebSocket (CDP 代理) 连接出错 (sessionId: ${sessionId}):`, error);
        settle(null);
      };
      const onClientData = (chunk: Buffer) => {
        // 只旁听帧头，不消费数据（http-proxy 负责转发）；ping / pong / close 等控制帧不算活动
        if (sessionId && frameCounter.push(chunk) > 0) {
          sessionManager.updateActivity(sessionId);
        }
      };

      /** 断开处理只走一次：'end' 和 'close' 通常先后各来一次，有时还有 'error' */
      const settle = (closedMessage: string | null) => {
        if (settled) {
          return;
        }
        settled = true;
        if (closedMessage) {
          logger.info(closedMessage);
        }
        socket.off('close', onClientClose);
        socket.off('end', onClientEnd);
        socket.off('error', onClientError);
        socket.off('data', onClientData);
        // 兜底：断开处理后上游可能还有数据在途，往已断开的客户端 socket 写会失败并
        // emit 'error'（EPIPE 等）。留一个监听保证任何时刻 socket 上的 'error' 都有人接，
        // 进程不会因为一条连接出错而退出。http-proxy 自己挂的监听原样保留——它收到
        // error / close 时会清理自己的上游连接
        socket.on('error', (socketError: Error) => {
          logger.debug(`断开处理后套接字上的错误已忽略 (sessionId: ${sessionId}):`, socketError);
        });
        logger.debug(`Cleaned up CDP proxy listeners for session ${sessionId}`);
        if (sessionId) {
          sessionManager.handleDisconnection(sessionId);
        }
      };

      socket.on('close', onClientClose);
      socket.on('end', onClientEnd);
      socket.on('error', onClientError);
      socket.on('data', onClientData);

      // !! 恢复原始逻辑：转发 WebSocket 连接到 CDP 端点（本地会话 → 本机端口；远程会话 → provider 的 wss 上游） !!
      proxyOptions.target = target;
      logger.info(`转发 WebSocket (CDP) 连接到上游 (sessionId: ${sessionId})`);
      this.proxy.ws(req, socket, head, proxyOptions as httpProxy.ServerOptions, (err: Error) => {
        logger.error(`代理 WebSocket (CDP) 连接失败 (sessionId: ${sessionId}):`, err);
        settle(null); // 断开处理只走一次，与 close / end / error 路径互斥
        // 不需要手动 destroy socket, proxy.ws 在出错时会处理
      });
    } catch (error: unknown) {
      logger.error('处理 WebSocket 升级请求失败:', error);
      // 避免在已知错误（如找不到会话）时重复通知断开
      if (sessionId && !(error instanceof Error && error.message.includes('Session not found'))) {
        try {
          sessionManager.handleDisconnection(sessionId);
        } catch (disconnectError: unknown) {
          logger.error(`Error calling handleDisconnection for ${sessionId} during upgrade error:`, disconnectError);
        }
      }
      if (!socket.destroyed) {
        try {
          socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
        } catch (writeError: unknown) {
          logger.warn('Failed to write error to socket during upgrade error handling:', writeError);
        }
        socket.destroy();
      }
    }
  }
}

// 向后兼容：创建默认的代理服务实例（使用 CONFIG）
import { CONFIG } from './config.js';
const defaultProxyService = new ProxyService(CONFIG);

export const proxyService = defaultProxyService;

export default ProxyService;
