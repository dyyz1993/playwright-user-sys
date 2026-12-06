import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { UserModel } from '../models/user.model.js';
import { SessionModel } from '../models/session/index.js';
import { createBrowserSession, releaseSession } from '../services/session.service.js';
import { logger } from '@shared/utils/logger.js';
import { UserStatus, SessionStatus } from '@shared/types/index.js';
import { env } from '../config/env.js';
import { getCapacityRetryAfterMs, toRetryAfterSeconds } from '../utils/response.js';
import {
  apiKeyHeaderSchema,
  apiKeyQuerySchema,
  apiKeySchema,
  cdpSessionIdParamSchema,
  hostHeaderSchema,
} from '../schemas/cdp.schema.js';

/** host 头不合法时使用的安全默认值（与原来的缺省值一致） */
function defaultHost(): string {
  return `localhost:${env.PORT || 3000}`;
}

/**
 * 取 API Key：query 优先，其次 header。
 * - 没传：返回 null（调用方回 401 "API Key required"）
 * - 传了但不合法（空白 / 超过 256 字符）：返回 'invalid'（调用方回 400）
 */
function getApiKey(request: FastifyRequest): string | null | 'invalid' {
  const query = apiKeyQuerySchema.safeParse(request.query);
  const header = apiKeyHeaderSchema.safeParse(request.headers);
  const rawKey =
    query.success && query.data.apiKey ? query.data.apiKey : header.success ? header.data['x-api-key'] : undefined;
  if (rawKey === undefined || rawKey === '') return null;
  return apiKeySchema.safeParse(rawKey).success ? rawKey : 'invalid';
}

async function authenticateUser(apiKey: string) {
  const user = await UserModel.findByApiKey(apiKey);
  if (!user || user.status !== UserStatus.ACTIVE) return null;
  return { id: user.id, username: user.username };
}

function buildWsUrl(request: FastifyRequest, sessionId: string, apiKey: string): string {
  if (env.PUBLIC_MANAGER_URL) {
    return `ws://${env.PUBLIC_MANAGER_URL}/ws/connect?sessionId=${sessionId}&apiKey=${apiKey}`;
  }
  if (env.PUBLIC_MACHINE_ENDPOINT) {
    return `ws://${env.PUBLIC_MACHINE_ENDPOINT}?sessionId=${sessionId}&apiKey=${apiKey}`;
  }
  const host = resolveHost(request.headers.host);
  return `ws://${host}/ws/connect?sessionId=${sessionId}&apiKey=${apiKey}`;
}

/**
 * host 头会被原样拼进 webSocketDebuggerUrl 返回给客户端，只放行 host[:port] 字符集；
 * 带换行 / 斜杠等非法字符时回退到安全默认值，不回显。
 */
function resolveHost(rawHost: string | undefined): string {
  const parsed = hostHeaderSchema.safeParse(rawHost ?? '');
  return parsed.success ? parsed.data : defaultHost();
}

const CDP_VERSION_RESPONSE = {
  Browser: 'Playwright-User-Sys/1.0.0',
  'Protocol-Version': '1.3',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'V8-Version': '12.0.0',
  'WebKit-Version': '537.36',
};

export default async function cdpRoutes(fastify: FastifyInstance): Promise<void> {
  const versionHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const apiKey = getApiKey(request);
      if (apiKey) {
        const user = await authenticateUser(apiKey);
        if (!user) {
          return reply.status(401).send({ error: 'Invalid API Key' });
        }

        const sessionResult = await createBrowserSession(user.id, {}, true);
        const wsUrl = buildWsUrl(request, sessionResult.sessionId, apiKey);

        return reply.send({
          ...CDP_VERSION_RESPONSE,
          webSocketDebuggerUrl: wsUrl,
        });
      }

      return reply.send(CDP_VERSION_RESPONSE);
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      logger.error('CDP /json/version error:', error);
      // 所有机器满员 / 都过载：暂时不可用，回 503 + Retry-After 而不是 500（issue #100）
      const retryAfterMs = getCapacityRetryAfterMs(error);
      if (retryAfterMs !== null) {
        reply.header('Retry-After', toRetryAfterSeconds(retryAfterMs));
        return reply.status(503).send({ error: errMsg });
      }
      return reply.status(500).send({ error: errMsg });
    }
  };

  fastify.get('/json/version', versionHandler);
  fastify.get('/json/version/', versionHandler);

  async function listHandler(request: FastifyRequest, reply: FastifyReply) {
    try {
      const apiKey = getApiKey(request);
      if (apiKey === 'invalid') {
        return reply.status(400).send({ error: 'Invalid API Key' });
      }
      if (!apiKey) {
        return reply.status(401).send([{ error: 'API Key required' }]);
      }

      const user = await authenticateUser(apiKey);
      if (!user) {
        return reply.status(401).send([{ error: 'Invalid API Key' }]);
      }

      const sessions = await SessionModel.getAllByUserId(user.id);
      const activeSessions = sessions.filter(
        (s) => s.status === SessionStatus.CONNECTED || s.status === SessionStatus.CREATED
      );

      const targets = await Promise.all(
        activeSessions.map(async (s) => {
          const wsUrl = buildWsUrl(request, s.id, apiKey);
          return {
            id: s.id,
            type: 'page',
            title: 'about:blank',
            url: 'about:blank',
            webSocketDebuggerUrl: wsUrl,
          };
        })
      );

      return reply.send(targets);
    } catch (error: unknown) {
      logger.error('CDP /json/list error:', error);
      return reply.status(500).send([{ error: 'Internal error' }]);
    }
  }

  fastify.get('/json', listHandler);
  fastify.get('/json/list', listHandler);

  fastify.put('/json/new', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const apiKey = getApiKey(request);
      if (apiKey === 'invalid') {
        return reply.status(400).send({ error: 'Invalid API Key' });
      }
      if (!apiKey) {
        return reply.status(401).send({ error: 'API Key required' });
      }

      const user = await authenticateUser(apiKey);
      if (!user) {
        return reply.status(401).send({ error: 'Invalid API Key' });
      }

      const sessionResult = await createBrowserSession(user.id, {}, true);
      const wsUrl = buildWsUrl(request, sessionResult.sessionId, apiKey);

      return reply.send({
        id: sessionResult.sessionId,
        type: 'page',
        title: 'about:blank',
        url: 'about:blank',
        webSocketDebuggerUrl: wsUrl,
      });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      logger.error('CDP /json/new error:', error);
      // 所有机器满员 / 都过载：暂时不可用，回 503 + Retry-After 而不是 500（issue #100）
      const retryAfterMs = getCapacityRetryAfterMs(error);
      if (retryAfterMs !== null) {
        reply.header('Retry-After', toRetryAfterSeconds(retryAfterMs));
        return reply.status(503).send({ error: errMsg });
      }
      return reply.status(500).send({ error: errMsg });
    }
  });

  fastify.get('/json/close/:sessionId', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const apiKey = getApiKey(request);
      if (apiKey === 'invalid') {
        return reply.status(400).send({ error: 'Invalid API Key' });
      }
      if (!apiKey) {
        return reply.status(401).send({ error: 'API Key required' });
      }

      const user = await authenticateUser(apiKey);
      if (!user) {
        return reply.status(401).send({ error: 'Invalid API Key' });
      }

      // 非法 sessionId 必然查不到：沿用原来的 404，不让它进数据库层
      const parsed = cdpSessionIdParamSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(404).send({ error: 'Session not found' });
      }
      const { sessionId } = parsed.data;

      const session = await SessionModel.findById(sessionId);
      if (!session) {
        return reply.status(404).send({ error: 'Session not found' });
      }

      if (session.user_id !== user.id) {
        return reply.status(403).send({ error: 'Forbidden' });
      }

      await releaseSession({
        sessionId,
        userId: user.id,
        machineId: session.machine_id ?? undefined,
      });

      return reply.send({ message: 'Session is closed' });
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      logger.error('CDP /json/close error:', error);
      return reply.status(500).send({ error: errMsg });
    }
  });
}
