import { SignOptions } from 'jsonwebtoken';
import { env } from './env.js';
import { getJwtSecret } from '../utils/auth.js';

export const config = {
  server: {
    port: env.PORT,
    host: env.HOST,
  },

  database: {
    client: env.DB_TYPE === 'mysql' ? 'mysql2' : 'better-sqlite3',
    connection:
      env.DB_TYPE === 'mysql'
        ? {
            host: env.DB_HOST,
            port: env.DB_PORT,
            user: env.DB_USER,
            password: env.DB_PASSWORD,
            database: env.DB_NAME,
          }
        : {
            filename: env.DB_FILENAME,
          },
    useNullAsDefault: true,
  },

  jwt: {
    secret: getJwtSecret(),
    expiresIn: (env.JWT_EXPIRES_IN || '7d') as SignOptions['expiresIn'],
  },

  session: {
    timeout: env.SESSION_TIMEOUT,
    maxPerUser: env.MAX_SESSIONS_PER_USER,
  },

  logging: {
    // 有测试只 mock env 对象的一部分，这里不依赖 env.js 的其它导出
    level: env.LOG_LEVEL ?? 'info',
    prettyPrint: !env.IS_PROD,
  },
};
