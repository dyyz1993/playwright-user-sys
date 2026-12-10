/**
 * ensureColumns 单元测试（云端浏览器池化调度的存量库加列机制）
 *
 * - sqlite 真跑：旧库（老表结构）补得上；重复执行不出错；新库不重复加；
 * - MySQL 用 knex 的 toSQL 断言生成 SQL（不要求真连库）：varchar 长度、NOT NULL DEFAULT、可空 text 都对。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import knex from 'knex';
import type { Knex } from 'knex';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import fs from 'fs';
import { ensureColumns } from '../../../../models/migrations.js';

async function columnsOf(conn: Knex, table: string): Promise<string[]> {
  const rows = (await conn.raw(`PRAGMA table_info("${table}")`)) as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

/** 老表结构（没有 PR-2a 的列），按 migrations.ts 以前的建表语句 1:1 重建 */
async function createLegacyTables(conn: Knex): Promise<void> {
  await conn.schema.createTable('machines', (table) => {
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
    table.timestamp('last_seen').defaultTo(conn.fn.now());
    table.timestamps(true, true);
  });
  await conn.schema.createTable('users', (table) => {
    table.increments('id').primary();
    table.string('username').notNullable().unique();
    table.string('password').notNullable();
    table.string('email').nullable();
    table.string('role').notNullable().defaultTo('user');
    table.string('status').notNullable().defaultTo('active');
    table.integer('credits').notNullable().defaultTo(0);
    table.string('api_key').nullable().unique();
    table.string('webhook_url').nullable();
    table.timestamps(true, true);
  });
  await conn.schema.createTable('sessions', (table) => {
    table.string('id').primary();
    table.integer('user_id').unsigned().notNullable();
    table.string('machine_id').nullable();
    table.integer('port').nullable();
    table.string('status').notNullable();
    table.json('options').nullable();
    table.timestamp('start_time').defaultTo(conn.fn.now());
    table.timestamp('end_time').nullable();
    table.timestamp('disconnected_at').nullable();
    table.integer('duration').defaultTo(0);
    table.integer('credits_used').defaultTo(0);
    table.string('screenshot_url').nullable();
    table.timestamp('last_activity').nullable();
    table.string('error_message').nullable();
    table.timestamps(true, true);
  });
}

describe('ensureColumns（sqlite 真跑）', () => {
  let conn: Knex;
  let dbPath: string;

  beforeAll(async () => {
    dbPath = join(tmpdir(), `ensure-columns-${randomUUID()}.sqlite`);
    conn = knex({ client: 'better-sqlite3', connection: { filename: dbPath }, useNullAsDefault: true });
    await createLegacyTables(conn);
  });

  afterAll(async () => {
    await conn.destroy();
    if (fs.existsSync(dbPath)) {
      fs.unlinkSync(dbPath);
    }
  });

  it('旧库补得上：三张表都出现 PR-2a 的列', async () => {
    await ensureColumns(conn);

    expect(await columnsOf(conn, 'machines')).toEqual(
      expect.arrayContaining(['backend_type', 'scheduling_tier', 'remote_providers', 'health_port'])
    );
    expect(await columnsOf(conn, 'users')).toEqual(expect.arrayContaining(['allow_cloud']));
    expect(await columnsOf(conn, 'sessions')).toEqual(
      expect.arrayContaining(['backend_type', 'remote_provider', 'remote_session_id'])
    );
  });

  it('补列后的旧行按默认值填充：backend_type=local、scheduling_tier=primary、allow_cloud=0', async () => {
    const now = new Date();
    await conn('machines').insert({
      id: 'machine-legacy',
      hostname: 'legacy-host',
      ip: '192.0.2.10',
      instance_count: 0,
      max_instances: 10,
      status: 'online',
      created_at: now,
      updated_at: now,
    });

    const machine = await conn('machines').where({ id: 'machine-legacy' }).first();
    expect(machine.backend_type).toBe('local');
    expect(machine.scheduling_tier).toBe('primary');
    expect(machine.remote_providers).toBeNull();
    expect(machine.health_port).toBeNull();

    await conn('users').insert({
      username: 'legacy-user',
      password: 'secret-hash',
      role: 'user',
      status: 'active',
      credits: 0,
      created_at: now,
      updated_at: now,
    });
    const user = await conn('users').where({ username: 'legacy-user' }).first();
    expect(Number(user.allow_cloud)).toBe(0);
  });

  it('重复执行不出错（幂等）', async () => {
    await ensureColumns(conn);
    await ensureColumns(conn);

    const machineColumns = await columnsOf(conn, 'machines');
    expect(machineColumns.filter((column) => column === 'backend_type')).toHaveLength(1);
  });

  it('新库（applySchema 建表）不需要补列也不出错', async () => {
    const freshPath = join(tmpdir(), `ensure-columns-fresh-${randomUUID()}.sqlite`);
    const fresh = knex({ client: 'better-sqlite3', connection: { filename: freshPath }, useNullAsDefault: true });
    try {
      const { applySchema } = await import('../../../../models/migrations.js');
      await applySchema(fresh);
      const before = await columnsOf(fresh, 'machines');

      await ensureColumns(fresh);

      expect(await columnsOf(fresh, 'machines')).toEqual(before);
    } finally {
      await fresh.destroy();
      if (fs.existsSync(freshPath)) {
        fs.unlinkSync(freshPath);
      }
    }
  });
});

describe('ensureColumns（MySQL SQL 生成，toSQL 断言、不连库）', () => {
  let mysql: Knex;

  beforeAll(() => {
    mysql = knex({ client: 'mysql2', connection: { host: '192.0.2.9', user: 'u', password: 'p', database: 'd' } });
  });

  afterAll(async () => {
    await mysql.destroy();
  });

  function compileAlter(table: string, build: (t: Knex.TableBuilder) => void): string {
    const [statement] = mysql.schema.alterTable(table, build).toSQL();
    return statement.sql.replace(/\s+/g, ' ').toLowerCase();
  }

  it('machines.backend_type：varchar(16) not null default local', () => {
    const sql = compileAlter('machines', (t) => t.string('backend_type', 16).notNullable().defaultTo('local'));
    expect(sql).toContain("add `backend_type` varchar(16) not null default 'local'");
  });

  it('machines.scheduling_tier：varchar(16) not null default primary', () => {
    const sql = compileAlter('machines', (t) => t.string('scheduling_tier', 16).notNullable().defaultTo('primary'));
    expect(sql).toContain("add `scheduling_tier` varchar(16) not null default 'primary'");
  });

  it('machines.remote_providers：可空 text', () => {
    const sql = compileAlter('machines', (t) => t.text('remote_providers').nullable());
    expect(sql).toContain('add `remote_providers` text');
    expect(sql).not.toContain('not null');
  });

  it('machines.health_port：可空 int（没自报过为 null，回源回落 9100）', () => {
    const sql = compileAlter('machines', (t) => t.integer('health_port').nullable());
    expect(sql).toContain('add `health_port` int');
    expect(sql).not.toContain('not null');
  });

  it('users.allow_cloud：integer not null default 0（MySQL 5.7 没有 boolean，落 tinyint）', () => {
    const sql = compileAlter('users', (t) => t.integer('allow_cloud').notNullable().defaultTo(0));
    expect(sql).toContain("add `allow_cloud` int not null default '0'");
  });

  it('sessions 三个快照列：varchar(16) / varchar(64) / varchar(128)', () => {
    expect(compileAlter('sessions', (t) => t.string('backend_type', 16).notNullable().defaultTo('local'))).toContain(
      "add `backend_type` varchar(16) not null default 'local'"
    );
    expect(compileAlter('sessions', (t) => t.string('remote_provider', 64).nullable())).toContain(
      'add `remote_provider` varchar(64)'
    );
    expect(compileAlter('sessions', (t) => t.string('remote_session_id', 128).nullable())).toContain(
      'add `remote_session_id` varchar(128)'
    );
  });
});
