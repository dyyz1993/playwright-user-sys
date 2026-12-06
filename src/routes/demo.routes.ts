import { FastifyInstance } from 'fastify';
import path from 'path';
import { fileURLToPath } from 'url';
import ejs from 'ejs';
import { DemoService } from '../services/demo.service.js';
import { zodToRequestSchema } from '../schemas/route-schema.js';
import { clientIpSchema, demoSessionBodySchema, demoSessionIdParamSchema } from '../schemas/demo.schema.js';
import { env, isDemoEnabled } from '../config/env.js';
import { getCapacityRetryAfterMs, toRetryAfterSeconds } from '../utils/response.js';
import { resolveViewsDir } from '../utils/paths.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// 模板不参与编译：按运行时布局解析（源码布局 src/views、镜像 /app/src/views），不能取本目录的上一级
const viewsDir = resolveViewsDir(__dirname);

const demoService = new DemoService();
let initialized = false;

async function ensureInit() {
  if (!initialized) {
    await demoService.initialize();
    initialized = true;
  }
}

export default async function demoRoutes(fastify: FastifyInstance) {
  fastify.get('/demo', async (_request, reply) => {
    const html = await ejs.renderFile(path.join(viewsDir, 'pages', 'demo.ejs'), {
      title: '远程浏览器体验',
      demoEnabled: isDemoEnabled(),
      idleTimeout: env.DEMO_IDLE_TIMEOUT,
    });
    reply.type('text/html').send(html);
  });

  // Demo 创建会话：每 IP 每分钟最多 5 次，防止资源耗尽
  fastify.post(
    '/api/demo/session',
    {
      config: {
        rateLimit: { max: 5, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      try {
        if (!isDemoEnabled()) {
          return reply.code(503).send({ success: false, error: 'Demo 功能已禁用' });
        }
        await ensureInit();

        let ip = request.ip || 'unknown';
        // 只有拿不到对端地址时才退回 x-forwarded-for（可伪造）；每一段都必须是合法 IP
        if (!request.ip) {
          const header = request.headers['x-forwarded-for'];
          const forwarded = clientIpSchema.safeParse(header ?? '');
          if (!forwarded.success) {
            return reply.code(400).send({ success: false, error: '无效的 x-forwarded-for 头' });
          }
          ip = forwarded.data;
        }
        const result = await demoService.createSession(ip);

        return reply.code(201).send({ success: true, data: result });
      } catch (error: unknown) {
        const rawMsg = error instanceof Error ? error.message : '创建会话失败';
        // 所有机器满员 / 都过载（issue #100）和「体验人数较多」一样是暂时不可用：503 + Retry-After
        const retryAfterMs = getCapacityRetryAfterMs(error);
        const temporarilyUnavailable = retryAfterMs !== null || rawMsg.includes('较多');
        const code = temporarilyUnavailable ? 503 : 500;
        if (retryAfterMs !== null) {
          reply.header('Retry-After', toRetryAfterSeconds(retryAfterMs));
        }
        const clientMsg =
          process.env.NODE_ENV === 'production'
            ? code === 503
              ? '当前使用人数较多，请稍后再试'
              : '创建会话失败'
            : rawMsg;
        return reply.code(code).send({ success: false, error: clientMsg });
      }
    }
  );

  fastify.get('/api/demo/session/:id/status', async (request, reply) => {
    // 非法 id 必然查不到会话：沿用原来的 404，而不是让它落到 500
    const parsed = demoSessionIdParamSchema.safeParse(request.params);
    if (!parsed.success) {
      return reply.code(404).send({ success: false, error: '会话不存在' });
    }
    const { id } = parsed.data;
    const status = demoService.getSessionStatus(id);
    if (!status) {
      return reply.code(404).send({ success: false, error: '会话不存在' });
    }
    return reply.send({ success: true, data: { sessionId: id, ...status } });
  });

  fastify.post(
    '/api/demo/activity',
    { schema: { body: zodToRequestSchema(demoSessionBodySchema) } },
    async (request, reply) => {
      const { sessionId } = demoSessionBodySchema.parse(request.body);
      const refreshed = demoService.refreshActivity(sessionId);
      return reply.send({ success: true, data: { refreshed } });
    }
  );

  fastify.get('/api/demo/stats', async (_request, reply) => {
    return reply.send({
      success: true,
      data: {
        activeSessions: demoService.getActiveCount(),
        maxSessions: demoService.getMaxSessions(),
      },
    });
  });

  fastify.delete('/api/demo/session', async (request, reply) => {
    const { sessionId } = demoSessionBodySchema.parse(request.body);
    await demoService.releaseSession(sessionId);
    return reply.send({ success: true });
  });
}
