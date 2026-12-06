import * as crypto from 'crypto';
import * as http from 'http';
import { z } from 'zod';

export function shortId(): string {
  return crypto.randomUUID().slice(0, 8);
}

const JWT_SECRET_ERROR = 'JWT_SECRET 必须在生产环境中设置至少 32 个字符的安全密钥';

/** 生产环境的密钥强度要求，与 utils/auth.ts 的 getJwtSecret 保持一致 */
const productionJwtSecretSchema = z.string().min(32, JWT_SECRET_ERROR);

/**
 * 调用时读取 JWT_SECRET（不缓存），优先级与 utils/auth.ts 的 getJwtSecret 一致：
 * process.env.JWT_SECRET > test 兜底值 > development 兜底值。
 * 区别在于生产环境缺失时不在这里抛错（启动时 env schema 已经拦过），但过短的密钥一律拒绝。
 */
export function getJwtSecret(): string {
  const secret =
    process.env.JWT_SECRET ||
    (process.env.NODE_ENV === 'test' ? 'test-secret-key-for-testing-only-32chars' : 'dev-only-secret-key');

  if (process.env.NODE_ENV === 'production' && !productionJwtSecretSchema.safeParse(secret).success) {
    throw new Error(JWT_SECRET_ERROR);
  }
  return secret;
}

export function extractTokenFromHeaderOrCookie(request: http.IncomingMessage): string | null {
  const bearer = request.headers.authorization?.startsWith('Bearer ')
    ? request.headers.authorization.split(' ')[1]
    : null;
  if (bearer) return bearer;

  const cookieHeader = request.headers.cookie;
  if (cookieHeader) {
    const tokenCookie = cookieHeader
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith('token='));
    if (tokenCookie) {
      return tokenCookie.split('=')[1] ?? null;
    }
  }
  return null;
}
