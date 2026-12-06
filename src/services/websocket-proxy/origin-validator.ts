import * as stream from 'stream';
import * as http from 'http';
import { logger } from '@shared/utils/logger.js';
import { rejectUpgrade } from './error-handler.js';

const ALLOWED_HOSTS = ['localhost', '127.0.0.1'];

function configuredAllowedOrigins(): string[] {
  return (process.env.WEBSOCKET_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function validateOrigin(
  origin: string | undefined,
  socket: stream.Duplex,
  request?: http.IncomingMessage
): boolean {
  if (!origin) return true;

  try {
    const originHost = new URL(origin).hostname;
    const forwardedHost = request?.headers['x-forwarded-host'];
    const hostHeader = Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost || request?.headers.host;
    if (hostHeader) {
      const requestHost = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(hostHeader) ? hostHeader : `http://${hostHeader}`)
        .hostname;
      if (originHost === requestHost) return true;
    }
    const explicitlyAllowed = configuredAllowedOrigins().includes(origin);
    const isAllowed =
      explicitlyAllowed ||
      ALLOWED_HOSTS.includes(originHost) ||
      (process.env.NODE_ENV === 'production' && !ALLOWED_HOSTS.includes(originHost));
    if (!isAllowed) {
      logger.warn(`WebSocket Origin 不被允许: ${origin}`);
      rejectUpgrade(socket, 403);
      return false;
    }
    return true;
  } catch {
    rejectUpgrade(socket, 403);
    return false;
  }
}
