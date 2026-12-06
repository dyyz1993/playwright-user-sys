import { loadAppModules } from './helpers/load-app-modules.js';
import path from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

const dbPath = path.join(tmpdir(), `unit-test-${randomUUID()}.sqlite`);
process.env.UNIT_TEST_SQLITE_PATH = dbPath;

export default async function setup() {
  console.log('[Unit GlobalSetup] Initializing SQLite for unit tests:', dbPath);

  process.env.NODE_ENV = 'test';
  process.env.DB_TYPE = 'sqlite';
  process.env.DB_PATH = dbPath;
  process.env.DB_NAME = 'playwright_test_user_sys';
  // env schema 在模块加载时校验；与 unit.setup.ts 给用例进程的值保持一致
  process.env.JWT_SECRET = 'test-secret-key-for-testing-only-32chars';
  process.env.JWT_EXPIRES_IN = '24h';
  process.env.ADMIN_PASSWORD = 'test-admin-password-for-testing';

  // 与管理端启动、集成测试走同一条建表路径（src/models/migrations.ts 的 applySchema，#104）；
  // env / 数据库单例在模块加载时读一次环境变量，所以要先设好再动态 import
  await loadAppModules(async () => {
    const { initDatabase } = await import('../config/database.js');
    const { applySchema } = await import('../models/migrations.js');

    const db = await initDatabase();
    try {
      await applySchema(db);
      console.log('[Unit GlobalSetup] applySchema completed');
    } finally {
      await db.destroy();
    }
  });
}
