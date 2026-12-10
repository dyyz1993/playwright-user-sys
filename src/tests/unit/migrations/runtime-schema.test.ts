import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import knex from 'knex';
import fs from 'fs';
import path from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { applySchema, runMigrations } from '../../../models/migrations.js';
import { db, initDatabase } from '../../../config/database.js';
import { env } from '../../../config/env.js';

/**
 * 建表结构只有一个真相：src/models/migrations.ts（#104）。
 *
 * 这里验证的是行为而不是源码文本：
 * - 空库上 applySchema 跑通，表 / 列 / 索引与管理端启动后一致；
 * - 再跑一次不报错（幂等），已有的表和表里的数据都不动；
 * - 管理端启动用的 runMigrations() 在已建好的库上重复执行也不报错；
 * - 已退役的 migrations/（knex）和 pnpm migrate 不会悄悄回来。
 */

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

const TABLES = [
  'users',
  'machines',
  'sessions',
  'operation_logs',
  'request_logs',
  'webhook_events',
  'credit_history',
  // 云端浏览器的费用与审计（PR-2b）
  'remote_browser_usage',
  'remote_provider_pricing',
  'remote_usage_reconciliation',
];

/** 运行时结构里各表的关键列：必须是模型代码读写的那些，缺一个线上就是 Unknown column */
const KEY_COLUMNS: Record<string, string[]> = {
  webhook_events: [
    'id',
    'user_id',
    'event_type',
    'payload',
    'delivered',
    'attempts',
    'last_attempt',
    'error',
    'created_at',
    'updated_at',
  ],
  sessions: [
    'id',
    'user_id',
    'machine_id',
    'port',
    'status',
    'options',
    // 云端浏览器池化调度：会话落在哪类机器 + 远程会话的 provider / 厂商会话 id
    'backend_type',
    'remote_provider',
    'remote_session_id',
    'start_time',
    'end_time',
    'disconnected_at',
    'duration',
    'credits_used',
    'screenshot_url',
    'last_activity',
    'error_message',
    'created_at',
    'updated_at',
  ],
  machines: [
    'id',
    'hostname',
    'ip',
    'grpc_port',
    'proxy_port',
    // 截图回源：机器自报的健康检查端口（没报过为 null）
    'health_port',
    'cpu_usage',
    'memory_usage',
    'disk_usage',
    'instance_count',
    'max_instances',
    'status',
    // 云端浏览器池化调度：机器类型 / 调度档位 / 自报 provider 列表
    'backend_type',
    'scheduling_tier',
    'remote_providers',
    'last_seen',
    'created_at',
    'updated_at',
  ],
  users: [
    'id',
    'username',
    'password',
    'email',
    'role',
    'status',
    'credits',
    'api_key',
    'webhook_url',
    // 云端浏览器池化调度：是否允许使用云端浏览器
    'allow_cloud',
    'created_at',
    'updated_at',
  ],
  credit_history: [
    'id',
    'user_id',
    'action',
    'amount',
    'balance_after',
    'description',
    'metadata',
    'created_at',
    'updated_at',
  ],
  operation_logs: ['id', 'admin_id', 'action', 'details', 'target_user_id', 'created_at', 'updated_at'],
  request_logs: [
    'id',
    'user_id',
    'method',
    'path',
    'status_code',
    'ip',
    'user_agent',
    'response_time',
    'created_at',
    'updated_at',
  ],
  // 云端用量流水（PR-2b）：模型代码读写的列（价目快照 + 免费额度记账分开两列）
  remote_browser_usage: [
    'id',
    'session_id',
    'user_id',
    'machine_id',
    'provider',
    'provider_kind',
    'provider_session_id',
    'scheduling_tier',
    'placement',
    'started_at',
    'segment_started_at',
    'ended_at',
    'duration_seconds',
    'end_reason',
    'pricing_id',
    'unit_price_per_hour',
    'currency',
    'billing_increment_seconds',
    'free_daily_seconds',
    'free_monthly_seconds',
    'quota_reset_hour_utc',
    'billable_seconds',
    'estimated_cost',
    'free_daily_used_seconds',
    'free_monthly_used_seconds',
    'free_quota_seconds',
    'charged_cost',
    'created_at',
    'updated_at',
  ],
  remote_provider_pricing: [
    'id',
    'provider_kind',
    'display_name',
    'currency',
    'price_per_hour',
    'billing_increment_seconds',
    'free_daily_seconds',
    'free_monthly_seconds',
    'quota_reset_hour_utc',
    'daily_budget_seconds',
    'source_url',
    'notes',
    'updated_by',
    'created_at',
    'updated_at',
  ],
  remote_usage_reconciliation: [
    'id',
    'period',
    'provider_kind',
    'our_seconds',
    'our_cost',
    'reported_seconds',
    'reported_cost',
    'entered_by',
    'note',
    'created_at',
    'updated_at',
  ],
};

const RUNTIME_INDEXES = [
  ['sessions', 'idx_sessions_user_id'],
  ['sessions', 'idx_sessions_machine_id'],
  ['sessions', 'idx_sessions_status'],
  ['sessions', 'idx_sessions_start_time'],
  ['credit_history', 'idx_credit_history_user_id'],
  ['credit_history', 'idx_credit_history_action'],
  ['operation_logs', 'idx_operation_logs_admin_id'],
  ['users', 'idx_users_status'],
  // 云端用量流水的查询索引（PR-2b）：预算护栏按 kind + 当日；总览 / 流水按用户 + 时间
  ['remote_browser_usage', 'idx_remote_usage_kind_started'],
  ['remote_browser_usage', 'idx_remote_usage_user_started'],
];

async function columnsOf(conn: knex.Knex, table: string): Promise<string[]> {
  const rows = (await conn.raw(`PRAGMA table_info("${table}")`)) as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

async function indexNamesOf(conn: knex.Knex, table: string): Promise<string[]> {
  const rows = (await conn.raw(`PRAGMA index_list("${table}")`)) as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

describe('运行时建表结构（src/models/migrations.ts）', () => {
  let conn: knex.Knex;
  let dbPath: string;

  beforeAll(async () => {
    dbPath = path.join(tmpdir(), `runtime-schema-${randomUUID()}.sqlite`);
    conn = knex({ client: 'better-sqlite3', connection: { filename: dbPath }, useNullAsDefault: true });
  });

  afterAll(async () => {
    await conn.destroy();
    if (fs.existsSync(dbPath)) {
      fs.unlinkSync(dbPath);
    }
  });

  it('空库上 applySchema 跑通，建出全部表（含 PR-2b 的三张云端用量表）', async () => {
    await applySchema(conn);

    const tables = (
      await conn.raw(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    ).map((row: { name: string }) => row.name);
    expect(tables.sort()).toEqual([...TABLES].sort());
  });

  it('PR-2b 的价目种子：新库补齐全部默认 kind，重复执行幂等、已改的行不动', async () => {
    await applySchema(conn);
    const kinds = (await conn('remote_provider_pricing').select('provider_kind')).map(
      (row: { provider_kind: string }) => row.provider_kind
    );
    expect(kinds.sort()).toEqual(
      ['browser-use', 'browserbase', 'browserless', 'cloudflare', 'hyperbrowser', 'kernel', 'static-ws', 'steel'].sort()
    );

    // 管理员改过的行不被种子覆盖；删掉的行只补回默认值
    await conn('remote_provider_pricing')
      .where({ provider_kind: 'cloudflare' })
      .update({ price_per_hour: 0.5, daily_budget_seconds: 999 });
    await conn('remote_provider_pricing').where({ provider_kind: 'kernel' }).del();

    await applySchema(conn);
    await applySchema(conn);

    const cloudflare = await conn('remote_provider_pricing').where({ provider_kind: 'cloudflare' }).first();
    expect(Number(cloudflare.price_per_hour)).toBe(0.5);
    expect(Number(cloudflare.daily_budget_seconds)).toBe(999);
    const kernel = await conn('remote_provider_pricing').where({ provider_kind: 'kernel' }).first();
    expect(kernel).toBeTruthy();
    expect(kernel.free_monthly_seconds).toBe(300000);
  });

  it('PR-2b 的三张表在旧库上补得上：删表后 applySchema 重建，数据互不干扰', async () => {
    await conn.schema.dropTable('remote_browser_usage');
    await conn.schema.dropTable('remote_usage_reconciliation');
    await conn('remote_provider_pricing').del();

    await applySchema(conn);

    for (const table of ['remote_browser_usage', 'remote_provider_pricing', 'remote_usage_reconciliation']) {
      expect(await conn.schema.hasTable(table), table).toBe(true);
    }
    // 删空的价目表重新补上种子
    const count = await conn('remote_provider_pricing').count('id as count').first();
    expect(Number(count?.count ?? 0)).toBeGreaterThanOrEqual(8);
  });

  it('knex 迁移那套没有、但模型代码要读写的列都在', async () => {
    for (const table of Object.keys(KEY_COLUMNS)) {
      expect(await columnsOf(conn, table), table).toEqual(expect.arrayContaining(KEY_COLUMNS[table]));
    }
  });

  it('性能索引都建上了', async () => {
    for (const [table, index] of RUNTIME_INDEXES) {
      expect(await indexNamesOf(conn, table), index).toContain(index);
    }
  });

  it('重复执行幂等：不报错，已有的表结构和表里的数据都不动', async () => {
    await conn('webhook_events').insert({
      user_id: 1,
      event_type: 'session.created',
      payload: '{}',
      delivered: false,
      attempts: 2,
      created_at: new Date(),
      updated_at: new Date(),
    });
    const before = await Promise.all(TABLES.map((table) => columnsOf(conn, table)));

    await applySchema(conn);
    await applySchema(conn);

    const after = await Promise.all(TABLES.map((table) => columnsOf(conn, table)));
    expect(after).toEqual(before);
    const rows = await conn('webhook_events').select('user_id', 'attempts');
    expect(rows).toEqual([{ user_id: 1, attempts: 2 }]);
  });

  it('管理端启动用的 runMigrations() 在已建好的库上重复执行不报错', async () => {
    await initDatabase();
    await runMigrations();
    await runMigrations();

    // runMigrations 会保证管理员存在；清掉，别影响共用这个 SQLite 文件的其它用例
    const admin = await db('users').where({ username: env.ADMIN_USERNAME }).first();
    expect(admin).toBeTruthy();
    expect(admin.role).toBe('admin');
    await db('users').where({ username: env.ADMIN_USERNAME }).del();
  });

  it('已退役的 knex 迁移不会悄悄回来', () => {
    expect(fs.existsSync(path.join(rootDir, 'migrations'))).toBe(false);
    expect(fs.existsSync(path.join(rootDir, 'knexfile.js'))).toBe(false);

    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(Object.keys(pkg.scripts).filter((name) => /^pre?migrate/.test(name))).toEqual([]);
    for (const [name, command] of Object.entries(pkg.scripts)) {
      expect(command, name).not.toContain('run-migrations');
      expect(command, name).not.toContain('run-proxy-port-migration');
    }
  });
});
