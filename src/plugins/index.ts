import { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import sensible from '@fastify/sensible';
import gracefulShutdown from 'fastify-graceful-shutdown';
import view from '@fastify/view';
import staticFiles from '@fastify/static';
import cookie from '@fastify/cookie';
import session from '@fastify/session';
import flash from '@fastify/flash';
import formbody from '@fastify/formbody';
import swagger from './swagger.plugin.js';
import authPlugin from './auth.plugin.js';
import errorHandlerPlugin from './error-handler.plugin.js';
import contentTypeParserPlugin from './content-type-parser.plugin.js';
import requestLoggerMiddleware from '../middlewares/request-logger.middleware.js';
import ejs from 'ejs';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from '../config/index.js';
import { getCorsOrigins, isHttpsEnabled } from '../config/env.js';
import { getGlobalRateLimitMax } from '../config/rate-limit.js';
import { logger } from '@shared/utils/logger.js';

export default fp(async function (fastify: FastifyInstance) {
  logger.info('开始注册所有插件...');

  // 注册 Rate Limit 插件（测试环境跳过，避免干扰安全测试）
  if (process.env.NODE_ENV !== 'test') {
    await fastify.register(rateLimit, {
      max: getGlobalRateLimitMax(), // 不设 RATE_LIMIT_MAX 时是 100
      timeWindow: '1 minute',
      keyGenerator: (request: { ip: string }) => request.ip,
    });
  }

  const isHttps = process.env.NODE_ENV === 'production' && isHttpsEnabled();
  await fastify.register(helmet, {
    ...(isHttps
      ? {
          strictTransportSecurity: {
            maxAge: 31536000,
            includeSubDomains: true,
          },
          contentSecurityPolicy: {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: [
                "'self'",
                "'unsafe-inline'",
                "'unsafe-eval'",
                'https://cdn.tailwindcss.com',
                'https://cdnjs.cloudflare.com',
              ],
              scriptSrcAttr: ["'unsafe-inline'"],
              styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.tailwindcss.com', 'https://cdnjs.cloudflare.com'],
              fontSrc: ["'self'", 'https://cdnjs.cloudflare.com', 'data:'],
              imgSrc: ["'self'", 'data:', 'blob:'],
              connectSrc: ["'self'", 'ws:', 'wss:'],
              frameSrc: ["'self'"],
              objectSrc: ["'none'"],
              upgradeInsecureRequests: [],
            },
          },
        }
      : {
          strictTransportSecurity: false,
          contentSecurityPolicy: {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: [
                "'self'",
                "'unsafe-inline'",
                "'unsafe-eval'",
                'https://cdn.tailwindcss.com',
                'https://cdnjs.cloudflare.com',
              ],
              scriptSrcAttr: ["'unsafe-inline'"],
              styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.tailwindcss.com', 'https://cdnjs.cloudflare.com'],
              fontSrc: ["'self'", 'https://cdnjs.cloudflare.com', 'data:'],
              imgSrc: ["'self'", 'data:', 'blob:'],
              connectSrc: ["'self'", 'ws:', 'wss:'],
              frameSrc: ["'self'"],
              objectSrc: ["'none'"],
              upgradeInsecureRequests: null,
            },
          },
        }),
    xFrameOptions: { action: 'deny' },
    xContentTypeOptions: true,
    xXssProtection: true,
    crossOriginEmbedderPolicy: false,
  });

  // 注册 CORS 插件
  const allowedOrigins = getCorsOrigins(process.env.NODE_ENV);

  await fastify.register(cors, {
    origin: (origin: string | undefined): Promise<string | boolean> => {
      if (!origin) return Promise.resolve(true);
      try {
        const originUrl = new URL(origin);
        if (originUrl.origin === 'null' || originUrl.protocol === 'file:') {
          return Promise.resolve(false);
        }
      } catch {
        return Promise.resolve(false);
      }
      if (allowedOrigins.includes(origin)) {
        return Promise.resolve(true);
      }
      try {
        const originHost = new URL(origin).host;
        for (const allowed of allowedOrigins) {
          try {
            if (new URL(allowed).host === originHost) {
              return Promise.resolve(true);
            }
          } catch {
            /* skip invalid URL */
          }
        }
      } catch {
        /* skip invalid origin */
      }
      return Promise.resolve(false);
    },
    credentials: true,
  });

  // 注册 Multipart 插件
  await fastify.register(multipart, {
    limits: {
      fileSize: 100 * 1024 * 1024,
      fieldSize: 1024 * 1024,
      files: 5,
      fields: 20,
    },
  });

  // 注册表单处理插件
  await fastify.register(formbody);

  // 注册 Sensible 插件
  await fastify.register(sensible);

  // 注册优雅关闭插件
  await fastify.register(gracefulShutdown);

  // 注册内容类型解析器插件
  await fastify.register(contentTypeParserPlugin);

  // 注册错误处理插件
  await fastify.register(errorHandlerPlugin);

  // 注册认证插件
  await fastify.register(authPlugin);

  // 注册请求日志中间件
  await fastify.register(requestLoggerMiddleware);

  // 注册 Swagger 插件
  await fastify.register(swagger);

  // 获取当前文件的目录路径
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const rootDir = path.resolve(__dirname, '../..');

  // 注册 Cookie 插件
  // 不设置 secret，因为 JWT token 本身已经签名了
  await fastify.register(cookie);

  await fastify.register(session, {
    cookieName: 'sessionId',
    secret: config.jwt.secret,
    cookie: {
      secure: process.env.NODE_ENV === 'production',
      httpOnly: true,
      sameSite: 'lax' as const,
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/',
    },
  } as unknown as Parameters<typeof session>[1]);

  // 注册 Flash 插件
  await fastify.register(flash);

  // 注册视图引擎
  await fastify.register(view, {
    engine: {
      ejs: ejs,
    },
    root: path.join(rootDir, 'src/views'),
    viewExt: 'ejs',
    layout: 'layouts/main',
    includeViewExtension: true,
  });

  // 注册静态文件插件
  await fastify.register(staticFiles, {
    root: path.join(rootDir, 'src/public'),
    prefix: '/public/',
  });

  // 注册截图静态文件插件
  await fastify.register(staticFiles, {
    root: path.join(rootDir, 'data/screenshots'),
    prefix: '/screenshots/',
    decorateReply: false, // 避免与上面的静态文件插件冲突
  });

  // 注册上传文件静态文件插件
  await fastify.register(staticFiles, {
    root: path.join(rootDir, 'data/uploads'),
    prefix: '/uploads/',
    decorateReply: false, // 避免与其他静态文件插件冲突
  });

  // 注册临时文件静态文件插件
  await fastify.register(staticFiles, {
    root: path.join(rootDir, 'data/temp'),
    prefix: '/temp/',
    decorateReply: false, // 避免与其他静态文件插件冲突
  });

  // 注册 browser-viewer 静态文件插件。
  // /demo 桌面端把 /browser-viewer/index.html 放在同源 iframe 里显示，而 helmet 给所有响应加的是
  // X-Frame-Options: DENY，两个头自相矛盾。现在（Chromium 实测）还能显示，是因为 CSP 里 helmet 默认带的
  // frame-ancestors 'self' 优先级更高；CSP 一变 iframe 就会被拦。所以只把这一组路径改成 SAMEORIGIN，
  // 让两个头说同一件事，不再依赖那条优先级规则。它单独放进一个子作用域，钩子只影响这里注册的路由。
  // helmet 是在 onRequest 钩子里写响应头的（@fastify/helmet 13.0.2），onSend 一定排在它后面。
  await fastify.register(async function browserViewerStatic(scope: FastifyInstance): Promise<void> {
    scope.addHook('onSend', (_request, reply, payload, done) => {
      reply.header('x-frame-options', 'SAMEORIGIN');
      done(null, payload);
    });
    await scope.register(staticFiles, {
      root: path.join(rootDir, 'public/browser-viewer'),
      prefix: '/browser-viewer/',
      decorateReply: false,
    });
  });

  // /chrome-viewer 是管理后台「实时画面」面板要放进同源 iframe 的查看器页面，和上面 /browser-viewer
  // 面对同样的矛盾（helmet 全局 DENY vs 同源嵌入），做法也相同：单独放进一个子作用域，onSend 里写
  // SAMEORIGIN，钩子只影响这里注册的路由；其它路径与全局 helmet 配置一律不动。
  await fastify.register(async function chromeViewerStatic(scope: FastifyInstance): Promise<void> {
    scope.addHook('onSend', (_request, reply, payload, done) => {
      reply.header('x-frame-options', 'SAMEORIGIN');
      done(null, payload);
    });
    await scope.register(staticFiles, {
      root: path.join(rootDir, 'public/chrome-viewer'),
      prefix: '/chrome-viewer/',
      decorateReply: false,
    });
  });

  logger.info('所有插件注册完成');
});
