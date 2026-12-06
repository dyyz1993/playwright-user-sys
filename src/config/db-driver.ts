import { logger } from '@shared/utils/logger.js';
import { env } from './env.js';
export type DbDriver = 'better-sqlite3' | 'node-sqlite';

export function getSqliteClient(): string {
  // 取值已由 env schema 校验为枚举，不再需要类型断言
  const driver: DbDriver = env.DB_DRIVER;

  switch (driver) {
    case 'better-sqlite3':
      return 'better-sqlite3';
    case 'node-sqlite':
      logger.warn('[DB] node:sqlite driver not yet supported, falling back to better-sqlite3');
      return 'better-sqlite3';
    default:
      return 'better-sqlite3';
  }
}

export async function checkNodeSqliteAvailability(): Promise<boolean> {
  try {
    await import('node:sqlite');
    return true;
  } catch {
    return false;
  }
}
