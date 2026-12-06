import { logger } from '@shared/utils/logger.js';
import { Knex } from 'knex';
import { db } from '../config/database.js';
import { env } from '../config/env.js';
import { UserRole, UserStatus } from '@shared/types/index.js';
import { hashPassword } from '../utils/auth.js';

/**
 * 建表结构的唯一真相（#104）：管理端启动时的 runMigrations()、集成 / 单元测试的初始化都走这里。
 * 历史上还有一套 migrations/（knex 迁移），两边的表结构早就不是一回事，已退役。
 *
 * 幂等：表不存在才建，所以空库和已有的库都可以重复跑。传入 knex 实例是为了给测试用的
 * 独立数据库建表；不传就是应用自己的连接。只建结构，不初始化管理员账号（那是 runMigrations 的事）。
 */
export async function createTables(dbInstance: Knex = db) {
  const tableExists = async (tableName: string) => {
    return dbInstance.schema.hasTable(tableName);
  };

  // 创建用户表
  if (!(await tableExists('users'))) {
    await dbInstance.schema.createTable('users', (table) => {
      table.increments('id').primary();
      table.string('username').notNullable().unique();
      table.string('password').notNullable();
      table.string('email').nullable();
      table.string('role').notNullable().defaultTo(UserRole.USER);
      table.string('status').notNullable().defaultTo(UserStatus.ACTIVE);
      table.integer('credits').notNullable().defaultTo(0);
      table.string('api_key').nullable().unique();
      table.string('webhook_url').nullable();
      table.timestamps(true, true);
    });

    logger.info('✅ 用户表创建成功');
  }

  // 创建实例机器表
  if (!(await tableExists('machines'))) {
    await dbInstance.schema.createTable('machines', (table) => {
      table.string('id').primary();
      table.string('hostname').notNullable();
      table.string('ip').notNullable();
      table.integer('grpc_port').nullable();
      table.integer('proxy_port').nullable();
      table.float('cpu_usage').defaultTo(0);
      table.float('memory_usage').defaultTo(0);
      table.float('disk_usage').defaultTo(0);
      table.integer('instance_count').defaultTo(0);
      table.integer('max_instances').defaultTo(10);
      table.string('status').defaultTo('online');
      table.timestamp('last_seen').defaultTo(dbInstance.fn.now());
      table.timestamps(true, true);
    });

    logger.info('✅ 实例机器表创建成功');
  }

  // 创建会话表
  if (!(await tableExists('sessions'))) {
    await dbInstance.schema.createTable('sessions', (table) => {
      table.string('id').primary();
      table.integer('user_id').unsigned().notNullable();
      table.string('machine_id').nullable();
      table.integer('port').nullable();
      table.string('status').notNullable();
      table.json('options').nullable();
      table.timestamp('start_time').defaultTo(dbInstance.fn.now());
      table.timestamp('end_time').nullable();
      table.timestamp('disconnected_at').nullable();
      table.integer('duration').defaultTo(0);
      table.integer('credits_used').defaultTo(0);
      table.string('screenshot_url').nullable();
      table.timestamp('last_activity').nullable();
      table.string('error_message').nullable();
      table.timestamps(true, true);
    });

    logger.info('✅ 会话表创建成功');
  }

  // 创建操作日志表
  if (!(await tableExists('operation_logs'))) {
    await dbInstance.schema.createTable('operation_logs', (table) => {
      table.increments('id').primary();
      table.integer('admin_id').unsigned().notNullable();
      table.string('action').notNullable();
      table.json('details').nullable();
      table.integer('target_user_id').unsigned().nullable();
      table.timestamps(true, true);
    });

    logger.info('✅ 操作日志表创建成功');
  }

  // 创建请求日志表
  if (!(await tableExists('request_logs'))) {
    await dbInstance.schema.createTable('request_logs', (table) => {
      table.increments('id').primary();
      table.integer('user_id').unsigned().nullable();
      table.string('method').notNullable();
      table.string('path').notNullable();
      table.integer('status_code').notNullable();
      table.string('ip').nullable();
      table.string('user_agent').nullable();
      table.integer('response_time').nullable();
      table.timestamps(true, true);
    });

    logger.info('✅ 请求日志表创建成功');
  }

  // 创建 Webhook 事件表
  if (!(await tableExists('webhook_events'))) {
    await dbInstance.schema.createTable('webhook_events', (table) => {
      table.increments('id').primary();
      table.integer('user_id').unsigned().notNullable();
      table.string('event_type').notNullable();
      table.json('payload').notNullable();
      table.boolean('delivered').defaultTo(false);
      table.integer('attempts').defaultTo(0);
      table.timestamp('last_attempt').nullable();
      table.string('error').nullable();
      table.timestamps(true, true);
    });

    logger.info('✅ Webhook 事件表创建成功');
  }

  // 创建积分历史表
  if (!(await tableExists('credit_history'))) {
    await dbInstance.schema.createTable('credit_history', (table) => {
      table.increments('id').primary();
      table.integer('user_id').unsigned().notNullable();
      table.string('action').notNullable(); // 'add', 'deduct', 'use'
      table.integer('amount').notNullable();
      table.integer('balance_after').notNullable();
      table.string('description').nullable();
      table.json('metadata').nullable();
      table.timestamps(true, true);
    });

    logger.info('✅ 积分历史表创建成功');
  }
}

/** 创建性能优化索引；已存在的索引跳过（MySQL 报 1061，SQLite 用 IF NOT EXISTS） */
export async function createIndexes(dbInstance: Knex = db) {
  const isMySQL = dbInstance.client.config.client === 'mysql2';
  const isSQLite = dbInstance.client.config.client === 'better-sqlite3';

  const safeCreateIndex = async (indexName: string, table: string, column: string) => {
    try {
      if (isMySQL) {
        await dbInstance.raw(`ALTER TABLE \`${table}\` ADD INDEX \`${indexName}\` (\`${column}\`)`);
      } else {
        await dbInstance.raw(`CREATE INDEX IF NOT EXISTS "${indexName}" ON "${table}" ("${column}")`);
      }
      logger.info(`✅ 索引 ${indexName} 创建成功`);
    } catch (err: unknown) {
      const error = err as { errno?: number; code?: string; message?: string };
      if (
        isMySQL &&
        (error.errno === 1061 || error.code === 'ER_DUP_KEYNAME' || error.message?.includes('already exists'))
      ) {
        logger.info(`⏭️ 索引 ${indexName} 已存在，跳过`);
      } else if (isSQLite && error.message?.includes('already exists')) {
        logger.info(`⏭️ 索引 ${indexName} 已存在，跳过`);
      } else {
        throw err;
      }
    }
  };

  // Sessions table indexes
  await safeCreateIndex('idx_sessions_user_id', 'sessions', 'user_id');
  await safeCreateIndex('idx_sessions_machine_id', 'sessions', 'machine_id');
  await safeCreateIndex('idx_sessions_status', 'sessions', 'status');
  await safeCreateIndex('idx_sessions_start_time', 'sessions', 'start_time');

  // Credit history indexes
  await safeCreateIndex('idx_credit_history_user_id', 'credit_history', 'user_id');
  await safeCreateIndex('idx_credit_history_action', 'credit_history', 'action');

  // Operation logs indexes
  await safeCreateIndex('idx_operation_logs_admin_id', 'operation_logs', 'admin_id');

  // Users status index
  await safeCreateIndex('idx_users_status', 'users', 'status');
}

// 初始化管理员账号
export async function initAdminUser() {
  const hashedPassword = await hashPassword(env.ADMIN_PASSWORD);

  const adminUser = await db('users').where({ username: env.ADMIN_USERNAME }).first();

  if (!adminUser) {
    await db('users').insert({
      username: env.ADMIN_USERNAME,
      password: hashedPassword,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
      credits: 9999999, // 管理员无限点数
      created_at: new Date(),
      updated_at: new Date(),
    });

    logger.info(`✅ 管理员账号 ${env.ADMIN_USERNAME} 创建成功`);
  } else {
    // 强制更新密码和角色，确保可以通过环境变量重置
    await db('users').where({ id: adminUser.id }).update({
      password: hashedPassword,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
      updated_at: new Date(),
    });

    logger.info(`✅ 管理员账号 ${env.ADMIN_USERNAME} 已更新 (确保密码与环境变量同步)`);
  }
}

/** 在指定连接上建出全部表和索引（只建结构，不建管理员账号） */
export async function applySchema(dbInstance: Knex = db): Promise<void> {
  await createTables(dbInstance);
  await createIndexes(dbInstance);
}

// 运行所有迁移：管理端启动时调用
export async function runMigrations() {
  try {
    logger.info('🔄 开始数据库迁移...');
    await applySchema();
    await initAdminUser();
    logger.info('✅ 数据库迁移完成');
  } catch (error: unknown) {
    logger.error('❌ 数据库迁移失败:', error);
    throw error;
  }
}

export default { runMigrations };
