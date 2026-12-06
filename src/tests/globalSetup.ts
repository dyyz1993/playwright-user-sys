import knex from 'knex';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from 'dotenv';
import { loadAppModules } from './helpers/load-app-modules.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

config({ path: path.join(rootDir, '.env.dev') });

const TEST_DB_NAME = 'playwright_test_user_sys';

const dbConfig = {
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '3306'),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
};

async function ensureTestDatabase(): Promise<void> {
  const adminDb = knex({
    client: 'mysql2',
    connection: {
      host: dbConfig.host,
      port: dbConfig.port,
      user: dbConfig.user,
      password: dbConfig.password,
    },
  });

  try {
    const [databases] = await adminDb.raw('SHOW DATABASES LIKE ?', [TEST_DB_NAME]);

    if (databases.length === 0) {
      console.log(`[全局初始化] 创建测试数据库: ${TEST_DB_NAME}`);
      await adminDb.raw(`CREATE DATABASE \`${TEST_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    } else {
      console.log(`[全局初始化] 测试数据库已存在: ${TEST_DB_NAME}`);
    }
  } finally {
    await adminDb.destroy();
  }
}

/**
 * 给测试库建表：走管理端启动时的同一条路径（src/models/migrations.ts 的 applySchema），
 * 这样集成测试验证的就是线上的表结构（#104）。
 *
 * env / 数据库单例在模块加载时读一次环境变量，所以 DB_* 必须先写进 process.env 再动态 import；
 * logger 模块加载时会起一个挡住退出的计时器，所以要包在 loadAppModules 里。
 * 只建结构和索引，不建管理员账号（各用例自己造用户）。
 */
async function runSchemaMigrations(): Promise<void> {
  process.env.DB_TYPE = 'mysql';
  process.env.DB_NAME = TEST_DB_NAME;
  // env schema 要求管理员密码至少 8 位；这里不建管理员，但模块加载时要能通过校验
  process.env.ADMIN_PASSWORD ||= 'test-admin-password-for-schema-init';

  await loadAppModules(async () => {
    const { initDatabase } = await import('../config/database.js');
    const { applySchema } = await import('../models/migrations.js');

    const testDb = await initDatabase();
    try {
      await applySchema(testDb);
      const [tables] = await testDb.raw('SHOW TABLES');
      console.log(
        `[全局初始化] applySchema（src/models/migrations.ts）建表完成，共 ${(tables as unknown[]).length} 张表`
      );
    } finally {
      await testDb.destroy();
    }
  });
}

export default async function setup() {
  console.log('\n========================================');
  console.log('[全局初始化] 开始初始化测试环境');
  console.log('========================================');

  process.env.NODE_ENV = 'test';

  const dbType = process.env.DB_TYPE || 'mysql';

  if (dbType !== 'mysql') {
    console.log(`[全局初始化] DB_TYPE=${dbType}, 跳过 MySQL 初始化`);
    console.log('========================================\n');
    return;
  }

  try {
    const net = await import('net');
    await new Promise<void>((resolve, reject) => {
      const sock = net.createConnection(
        parseInt(process.env.DB_PORT || '3306'),
        process.env.DB_HOST || 'localhost',
        () => {
          sock.end();
          resolve();
        }
      );
      sock.on('error', reject);
    });
  } catch {
    console.log(`[全局初始化] ⚠️ MySQL 不可达, 切换到 SQLite`);
    process.env.DB_TYPE = 'sqlite';
    console.log('========================================\n');
    return;
  }

  process.env.DB_TYPE = 'mysql';

  try {
    await ensureTestDatabase();
    await runSchemaMigrations();
    console.log('========================================');
    console.log('[全局初始化] 测试环境初始化完成');
    console.log('========================================\n');
  } catch (error: unknown) {
    console.error('[全局初始化] 初始化失败:', error);
    throw error;
  }
}
