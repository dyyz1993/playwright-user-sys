import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'fs';
import path from 'path';

import { db, initDatabase } from '../../../config/database.js';
import { clearAllTables } from '../../helpers/database.js';
import { seedBodySchema } from '../../../schemas/admin-api.schema.js';
import * as AdminTestService from '../../../services/admin-test.service.js';
import { PRICING_SEEDS } from '../../../models/remote/remote-pricing.model.js';

/**
 * B-08a 造数接口：服务层造数与清理（真实 SQLite，建表走 unit.globalSetup 的 applySchema）
 *
 * 造数接口按字段原样插入；清理只删造出来的数据（按前缀匹配）及其关联记录。
 */

const PREFIX = 'e2e_ut_';
const uploadsDir = path.join(process.cwd(), 'data', 'uploads');

let seq = 0;
const uniq = (base: string) => `${base}_${Date.now()}_${++seq}`;

/** 测试自己建的非造数文件（不属于造数数据，断言它活过清理后要手工清掉） */
const keptFiles: string[] = [];

function createUploadFile(fileName: string, content = 'seed-test'): string {
  mkdirSync(uploadsDir, { recursive: true });
  const filePath = path.join(uploadsDir, fileName);
  writeFileSync(filePath, content);
  return filePath;
}

async function getUser(id: number) {
  return db('users').where({ id }).first();
}

async function getMachine(id: string) {
  return db('machines').where({ id }).first();
}

async function getSession(id: string) {
  return db('sessions').where({ id }).first();
}

beforeAll(async () => {
  await initDatabase();
});

beforeEach(async () => {
  await clearAllTables();
});

afterAll(() => {
  for (const filePath of keptFiles) {
    if (existsSync(filePath)) unlinkSync(filePath);
  }
});

describe('AdminTestService.seed 五类数据', () => {
  it('用户：全字段插入并返回 id；密码哈希与 API Key 真实生成；created_at 覆盖生效', async () => {
    const username = uniq('e2e_user_full');
    const createdAt = '2026-01-15T10:00:00.000Z';

    const body = seedBodySchema.parse({
      users: [
        {
          username,
          password: 'password123',
          role: 'admin',
          status: 'inactive',
          credits: 500,
          email: 'seed@example.com',
          created_at: createdAt,
        },
      ],
    });

    const result = await AdminTestService.seed(body, 1);

    expect(result.users).toHaveLength(1);
    const [id] = result.users;
    expect(Number.isInteger(id)).toBe(true);

    const row = await getUser(id);
    expect(row).toBeTruthy();
    expect(row.username).toBe(username);
    // 不绕过创建逻辑：密码是哈希值，API Key 已生成
    expect(row.password).toBeTruthy();
    expect(row.password).not.toBe('password123');
    expect(row.api_key).toBeTruthy();
    expect(row.role).toBe('admin');
    expect(row.status).toBe('inactive');
    expect(row.credits).toBe(500);
    expect(row.email).toBe('seed@example.com');
    expect(new Date(row.created_at).toISOString()).toBe(createdAt);
  });

  it('用户：只给 username 时走缺省值（role=user / status=active / credits=0），密码由服务层生成', async () => {
    const username = uniq('e2e_user_min');

    const body = seedBodySchema.parse({ users: [{ username }] });
    const result = await AdminTestService.seed(body, 1);

    const row = await getUser(result.users[0]);
    expect(row.role).toBe('user');
    expect(row.status).toBe('active');
    expect(row.credits).toBe(0);
    // 缺省密码也要合规（≥8 位），且经过哈希，不是明文
    expect(row.password).toBeTruthy();
    expect((row.password as string).length).toBeGreaterThan(8);
    expect(row.password).not.toBe(username);
    expect(row.api_key).toBeTruthy();
  });

  it('机器：hostname + ip 插入并返回 id；无 id 自动生成；缺省 offline / 0 / 10', async () => {
    const hostname = uniq('e2e-host');

    const body = seedBodySchema.parse({ machines: [{ hostname, ip: '10.0.0.7' }] });
    const result = await AdminTestService.seed(body, 1);

    expect(result.machines).toHaveLength(1);
    const machineId = result.machines[0];
    expect(typeof machineId).toBe('string');
    expect(machineId.length).toBeGreaterThan(0);

    const row = await getMachine(machineId);
    expect(row.hostname).toBe(hostname);
    expect(row.ip).toBe('10.0.0.7');
    expect(row.status).toBe('offline');
    expect(row.instance_count).toBe(0);
    expect(row.max_instances).toBe(10);
  });

  it('机器：给定 id 时按给定 id 插入；「繁忙」形态（online 且 instance_count ≥ max_instances）可直接造', async () => {
    const machineId = `e2e-m-${Date.now()}`;
    const body = seedBodySchema.parse({
      machines: [
        {
          id: machineId,
          hostname: uniq('e2e-host-busy'),
          ip: '10.0.0.8',
          status: 'online',
          instance_count: 10,
          max_instances: 10,
        },
      ],
    });

    const result = await AdminTestService.seed(body, 1);
    expect(result.machines).toEqual([machineId]);

    const row = await getMachine(machineId);
    expect(row.status).toBe('online');
    expect(row.instance_count).toBe(10);
    expect(row.max_instances).toBe(10);
  });

  it('会话：最小字段（user_id + status）插入返回 id；start_time 未给时落库不为空（数据库默认）', async () => {
    const owner = await createRawUser(uniq('e2e_sess_owner'));
    const body = seedBodySchema.parse({ sessions: [{ user_id: owner.id, status: 'connected' }] });

    const result = await AdminTestService.seed(body, 1);

    expect(result.sessions).toHaveLength(1);
    const sessionId = result.sessions[0];
    expect(typeof sessionId).toBe('string');

    const row = await getSession(sessionId);
    expect(row.user_id).toBe(owner.id);
    expect(row.status).toBe('connected');
    expect(row.start_time).toBeTruthy();
    expect(row.duration).toBe(0);
    expect(row.credits_used).toBe(0);
  });

  it('会话：全字段原样插入，options 以 JSON 原样存取', async () => {
    const owner = await createRawUser(uniq('e2e_sess_owner'));
    const startTime = '2026-02-01T08:00:00.000Z';
    const endTime = '2026-02-01T09:30:00.000Z';
    const options = { viewport: { width: 1440, height: 900 }, tags: ['e2e'] };

    const body = seedBodySchema.parse({
      sessions: [
        {
          user_id: owner.id,
          machine_id: 'e2e-machine-1',
          port: 9222,
          status: 'completed',
          start_time: startTime,
          end_time: endTime,
          created_at: startTime,
          last_activity: endTime,
          duration: 5400,
          credits_used: 9,
          error_message: null,
          options,
          screenshot_url: null,
        },
      ],
    });

    const result = await AdminTestService.seed(body, 1);
    const row = await getSession(result.sessions[0]);

    expect(row.machine_id).toBe('e2e-machine-1');
    expect(row.port).toBe(9222);
    expect(row.status).toBe('completed');
    expect(new Date(row.start_time).toISOString()).toBe(startTime);
    expect(new Date(row.end_time).toISOString()).toBe(endTime);
    expect(row.duration).toBe(5400);
    expect(row.credits_used).toBe(9);
    expect(row.error_message).toBeNull();
    expect(row.screenshot_url).toBeNull();
    const storedOptions = typeof row.options === 'string' ? JSON.parse(row.options) : row.options;
    expect(storedOptions).toEqual(options);
  });

  it('会话状态只能是六个状态之一，其它值在 schema 层被拒（路由层回 400）', () => {
    expect(() => seedBodySchema.parse({ sessions: [{ user_id: 1, status: 'busy' }] })).toThrow();
    for (const status of ['created', 'connected', 'disconnected', 'expired', 'error', 'completed']) {
      expect(() => seedBodySchema.parse({ sessions: [{ user_id: 1, status }] })).not.toThrow();
    }
  });

  it('积分流水：按字段原样插入并返回 id', async () => {
    const owner = await createRawUser(uniq('e2e_credit_owner'));
    const createdAt = '2026-03-01T12:00:00.000Z';

    const body = seedBodySchema.parse({
      creditHistory: [
        {
          user_id: owner.id,
          action: 'recharge',
          amount: 100,
          balance_after: 150,
          description: 'e2e 充值',
          created_at: createdAt,
        },
        { user_id: owner.id, action: 'use', amount: 30, balance_after: 120 },
      ],
    });

    const result = await AdminTestService.seed(body, 1);
    expect(result.creditHistory).toHaveLength(2);
    for (const id of result.creditHistory) expect(Number.isInteger(id)).toBe(true);

    const rows = await db('credit_history').where({ user_id: owner.id }).orderBy('id');
    expect(rows).toHaveLength(2);
    expect(rows[0].action).toBe('recharge');
    expect(rows[0].amount).toBe(100);
    expect(rows[0].balance_after).toBe(150);
    expect(rows[0].description).toBe('e2e 充值');
    expect(new Date(rows[0].created_at).toISOString()).toBe(createdAt);
    expect(rows[1].action).toBe('use');
    expect(rows[1].balance_after).toBe(120);
  });

  it('操作日志：不传 admin_id 时记到当前登录管理员名下；details 对象转 JSON 存储', async () => {
    const adminId = 42;
    const body = seedBodySchema.parse({
      operationLogs: [
        { action: 'login', details: { ip: '127.0.0.1' }, created_at: '2026-04-01T06:00:00.000Z' },
        { action: 'create_user', admin_id: 7, target_user_id: 9, details: 'plain-text-details' },
      ],
    });

    const result = await AdminTestService.seed(body, adminId);
    expect(result.operationLogs).toHaveLength(2);

    const rows = await db('operation_logs').orderBy('id');
    expect(rows).toHaveLength(2);
    expect(rows[0].admin_id).toBe(adminId);
    expect(rows[0].action).toBe('login');
    const storedDetails = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect(storedDetails).toEqual({ ip: '127.0.0.1' });
    expect(new Date(rows[0].created_at).toISOString()).toBe('2026-04-01T06:00:00.000Z');

    expect(rows[1].admin_id).toBe(7);
    expect(rows[1].target_user_id).toBe(9);
    expect(rows[1].details).toBe('plain-text-details');
  });

  it('各类 id 数组与入参顺序一致（一次造多类、多条）', async () => {
    const u1 = uniq('e2e_batch_a');
    const u2 = uniq('e2e_batch_b');
    const body = seedBodySchema.parse({
      users: [{ username: u1 }, { username: u2 }],
      machines: [
        { hostname: uniq('e2e-h1'), ip: '10.1.0.1' },
        { hostname: uniq('e2e-h2'), ip: '10.1.0.2' },
      ],
      sessions: [
        { user_id: 1, status: 'created' },
        { user_id: 1, status: 'expired' },
        { user_id: 1, status: 'error' },
      ],
    });

    const result = await AdminTestService.seed(body, 1);

    expect(result.users).toHaveLength(2);
    const userRows = await db('users').whereIn('username', [u1, u2]).orderBy('id');
    expect(userRows.map((r: { id: number }) => r.id)).toEqual(result.users);

    expect(result.machines).toHaveLength(2);
    const machineRows = await db('machines').whereIn('id', result.machines);
    expect(machineRows).toHaveLength(2);

    expect(result.sessions).toHaveLength(3);
    const sessionRows = await db('sessions').whereIn('id', result.sessions);
    const statusById = new Map(sessionRows.map((s: { id: string; status: string }) => [s.id, s.status]));
    expect(result.sessions.map((id) => statusById.get(id))).toEqual(['created', 'expired', 'error']);
  });
});

describe('AdminTestService.seed 云端数据（PR-2c 端到端用）', () => {
  it('cloudUsage：按字段插入流水行（含在跑与重连段），session_id 冲突时忽略而不是抛错', async () => {
    const user = await createRawUser(uniq('cloud_user'));
    const machineId = `cloud-m-${Date.now()}`;
    await db('machines').insert({
      id: machineId,
      hostname: uniq('cloud-host'),
      ip: '10.3.0.1',
      status: 'online',
      created_at: new Date(),
      updated_at: new Date(),
    });
    const startedAt = new Date(Date.now() - 3600 * 1000);

    const result = await AdminTestService.seed(
      {
        ...seedBodySchema.parse({}),
        cloudUsage: [
          {
            session_id: uniq('cloud-sess'),
            user_id: user.id,
            machine_id: machineId,
            provider: 'cf-free',
            provider_kind: 'cloudflare',
            provider_session_id: 'vendor-1',
            scheduling_tier: 'fallback',
            placement: 'cloud_only',
            started_at: startedAt.toISOString(),
            ended_at: new Date(startedAt.getTime() + 90 * 1000).toISOString(),
            duration_seconds: 90,
            end_reason: 'released',
            unit_price_per_hour: 0.09,
            billable_seconds: 90,
            estimated_cost: 0.00225,
            free_quota_seconds: 0,
            charged_cost: 0.00225,
          },
          {
            session_id: uniq('cloud-sess'),
            user_id: user.id,
            provider: 'hb-1',
            provider_kind: 'hyperbrowser',
            scheduling_tier: 'overflow',
            placement: 'auto',
            started_at: startedAt.toISOString(),
            segment_started_at: new Date(startedAt.getTime() + 60 * 1000).toISOString(),
            ended_at: null,
            duration_seconds: 45,
            end_reason: null,
            billable_seconds: 45,
            estimated_cost: 0.001125,
            free_quota_seconds: 0,
            charged_cost: 0.001125,
          },
        ],
      },
      1
    );

    expect(result.cloudUsage).toHaveLength(2);
    const rows = await db('remote_browser_usage').whereIn('id', result.cloudUsage);
    const bySession = new Map(
      rows.map(
        (row: {
          session_id: string;
          scheduling_tier: string;
          placement: string;
          end_reason: string | null;
          segment_started_at: Date;
          started_at: Date;
        }) => [row.session_id, row]
      )
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(bySession.get(row.session_id)).toBeTruthy();
    }
    const ended = rows.find((row: { end_reason: string | null }) => row.end_reason === 'released');
    expect(ended?.scheduling_tier).toBe('fallback');
    expect(ended?.placement).toBe('cloud_only');
    const running = rows.find((row: { end_reason: string | null }) => row.end_reason === null);
    // SQLite / MySQL 读回的 timestamp 可能是 Date 或字符串，统一过 new Date 再比
    const runningSegmentStart = new Date(running?.segment_started_at as string | number | Date).getTime();
    const runningBaseStart = new Date(running?.started_at as string | number | Date).getTime();
    expect(runningSegmentStart).toBeGreaterThan(runningBaseStart);

    // 同 session_id 再造一次：unique 冲突走 ignore，不新增行、不抛错（不同驱动下 ignore 的返回值不一致，按行数断言）
    await AdminTestService.seed(
      {
        ...seedBodySchema.parse({}),
        cloudUsage: [
          {
            session_id: (ended as { session_id: string }).session_id,
            user_id: user.id,
            provider: 'cf-free',
            provider_kind: 'cloudflare',
            scheduling_tier: 'fallback',
            placement: 'auto',
            started_at: startedAt.toISOString(),
            duration_seconds: 1,
          },
        ],
      },
      1
    );
    const rowCount = await db('remote_browser_usage')
      .where({ session_id: (ended as { session_id: string }).session_id })
      .count('* as c');
    expect(Number((rowCount[0] as { c: number }).c)).toBe(1);
    expect(await db('remote_browser_usage').whereIn('id', result.cloudUsage)).toHaveLength(2);
  });

  it('cloudReconciliation：按字段插入对账行；clearSeeded 按 note 前缀清理、别的行保留', async () => {
    const mine = await AdminTestService.seed(
      {
        ...seedBodySchema.parse({}),
        cloudReconciliation: [
          {
            period: '2026-11',
            provider_kind: 'cloudflare',
            our_seconds: 3600,
            our_cost: 0.09,
            reported_seconds: 3600,
            reported_cost: 0.09,
            note: `${PREFIX} 云端对账一致`,
          },
        ],
      },
      1
    );
    expect(mine.cloudReconciliation).toHaveLength(1);
    const mineRow = await db('remote_usage_reconciliation').where({ id: mine.cloudReconciliation[0] }).first();
    expect(mineRow.period).toBe('2026-11');
    expect(Number(mineRow.our_seconds)).toBe(3600);

    // 别人的行（note 不带前缀）：必须活过清理
    const otherRow = await AdminTestService.seed(
      {
        ...seedBodySchema.parse({}),
        cloudReconciliation: [
          { period: '2026-12', provider_kind: 'hyperbrowser', our_seconds: 1, our_cost: 0, note: '别的任务的记录' },
        ],
      },
      1
    );

    const deleted = await AdminTestService.clearSeeded(PREFIX);
    expect(deleted.cloudReconciliation).toBe(1);
    expect(await db('remote_usage_reconciliation').where({ id: mine.cloudReconciliation[0] }).first()).toBeUndefined();
    expect(await db('remote_usage_reconciliation').where({ id: otherRow.cloudReconciliation[0] }).first()).toBeTruthy();
    await db('remote_usage_reconciliation').where({ id: otherRow.cloudReconciliation[0] }).del();
  });

  it('cloudPricingReset：价目重置为模型种子（逐字段与 remote-pricing.model.ts 的 PRICING_SEEDS 一致）', async () => {
    // 先造一个「管理员改过」的价目，重置后必须回到种子值
    await db('remote_provider_pricing').insert({
      provider_kind: 'cloudflare',
      display_name: '被管理员改过的名字',
      currency: 'USD',
      price_per_hour: 0.99,
      billing_increment_seconds: 60,
      free_daily_seconds: null,
      free_monthly_seconds: null,
      quota_reset_hour_utc: 12,
      daily_budget_seconds: 9999,
      source_url: null,
      notes: null,
      updated_by: null,
      created_at: new Date(),
      updated_at: new Date(),
    });

    await AdminTestService.seed({ ...seedBodySchema.parse({}), cloudPricingReset: true }, 1);

    const kinds = await db('remote_provider_pricing').orderBy('provider_kind');
    expect(kinds.map((row: { provider_kind: string }) => row.provider_kind).sort()).toEqual(
      [...PRICING_SEEDS.map((seed) => seed.kind)].sort()
    );
    for (const seed of PRICING_SEEDS) {
      const row = (await db('remote_provider_pricing').where({ provider_kind: seed.kind }).first()) as Record<
        string,
        string | number | null
      >;
      expect(row).toBeTruthy();
      expect(row.display_name).toBe(seed.displayName);
      expect(Number(row.price_per_hour)).toBe(seed.pricePerHour);
      expect(row.billing_increment_seconds).toBe(seed.increment);
      expect(row.free_daily_seconds).toBe(seed.freeDaily);
      expect(row.free_monthly_seconds).toBe(seed.freeMonthly);
      expect(row.quota_reset_hour_utc).toBe(seed.resetHour);
      expect(row.daily_budget_seconds).toBe(seed.budget);
      expect(row.source_url).toBe(seed.sourceUrl);
      expect(row.notes).toBe(seed.notes);
    }
  });
});

describe('AdminTestService.clearSeeded 清理范围', () => {
  it('只删前缀命中的造数数据及其关联记录，不碰别的数据', async () => {
    // ---- 非造数数据（不带前缀，必须活过清理）----
    const keepUser = await createRawUser(uniq('keep_user'));
    const keepMachineId = `keep-m-${Date.now()}`;
    await db('machines').insert({
      id: keepMachineId,
      hostname: uniq('keep-host'),
      ip: '10.2.0.1',
      status: 'online',
      created_at: new Date(),
      updated_at: new Date(),
    });
    const keepSessionId = `keep-s-${Date.now()}`;
    await db('sessions').insert({
      id: keepSessionId,
      user_id: keepUser.id,
      machine_id: keepMachineId,
      status: 'completed',
      created_at: new Date(),
      updated_at: new Date(),
    });
    await db('credit_history').insert({
      user_id: keepUser.id,
      action: 'use',
      amount: 1,
      balance_after: 99,
      created_at: new Date(),
      updated_at: new Date(),
    });
    await db('operation_logs').insert({
      admin_id: 1,
      action: 'keep_action',
      target_user_id: keepUser.id,
      created_at: new Date(),
      updated_at: new Date(),
    });
    // 前缀相近但不是这个前缀的用户（证明是精确前缀匹配，不是 LIKE 通配）
    const nearPrefixUser = await createRawUser('e2e_utx_escape');

    // ---- 造数数据（带前缀）----
    const seededUsers = await AdminTestService.seed(
      seedBodySchema.parse({ users: [{ username: `${PREFIX}alice` }, { username: `${PREFIX}bob` }] }),
      1
    );
    const seededMachines = await AdminTestService.seed(
      seedBodySchema.parse({
        machines: [{ hostname: `${PREFIX}host-1`, ip: '10.2.1.1', status: 'offline' }],
      }),
      1
    );
    const aliceId = seededUsers.users[0];
    const bobId = seededUsers.users[1];
    const seededMachineId = seededMachines.machines[0];

    // 会话：造数用户名下 1 条 + 普通用户挂在造数机器上的 1 条（机器命中也要删）
    const seededSessions = await AdminTestService.seed(
      seedBodySchema.parse({
        sessions: [
          { user_id: aliceId, status: 'created' },
          { user_id: keepUser.id, machine_id: seededMachineId, status: 'connected' },
        ],
      }),
      1
    );
    // 积分流水：造数用户 2 条
    await AdminTestService.seed(
      seedBodySchema.parse({
        creditHistory: [
          { user_id: aliceId, action: 'recharge', amount: 10, balance_after: 10 },
          { user_id: bobId, action: 'use', amount: 3, balance_after: 7 },
        ],
      }),
      1
    );
    // 操作日志：admin_id 命中 1 条、target_user_id 命中 1 条
    const seededLogs = await AdminTestService.seed(
      seedBodySchema.parse({
        operationLogs: [
          { action: 'login', admin_id: aliceId },
          { action: 'delete_user', target_user_id: bobId },
        ],
      }),
      1
    );

    // ---- 上传文件：落盘名是「时间戳-随机数-原名」，前缀在中间 ----
    const ts = Date.now();
    const seededFileMid = createUploadFile(`${ts}-123456789-${PREFIX}fixture.png`);
    const seededFileHead = createUploadFile(`${PREFIX}direct.bin`);
    const keptFile = createUploadFile(`${ts}-987654321-plain.png`, 'keep-me');
    keptFiles.push(keptFile);

    // ---- 执行清理 ----
    const deleted = await AdminTestService.clearSeeded(PREFIX);

    // 返回每类删了多少行
    expect(deleted).toEqual({
      users: 2,
      machines: 1,
      sessions: 2,
      creditHistory: 2,
      operationLogs: 2,
      files: 2,
      cloudUsage: 0,
      cloudReconciliation: 0,
    });

    // 前缀数据全部消失
    expect(await getUser(aliceId)).toBeUndefined();
    expect(await getUser(bobId)).toBeUndefined();
    expect(await getMachine(seededMachineId)).toBeUndefined();
    expect(await getSession(seededSessions.sessions[0])).toBeUndefined();
    expect(await getSession(seededSessions.sessions[1])).toBeUndefined();
    expect((await db('credit_history').where({ user_id: aliceId })).length).toBe(0);
    expect((await db('operation_logs').whereIn('id', seededLogs.operationLogs)).length).toBe(0);

    // 非造数数据原样保留
    expect(await getUser(keepUser.id)).toBeTruthy();
    expect(await getUser(nearPrefixUser.id)).toBeTruthy();
    expect(await getMachine(keepMachineId)).toBeTruthy();
    expect(await getSession(keepSessionId)).toBeTruthy();
    expect((await db('credit_history').where({ user_id: keepUser.id })).length).toBe(1);
    expect((await db('operation_logs').where({ action: 'keep_action' })).length).toBe(1);

    // 文件：名字包含前缀的删掉（包括前缀在中间的），不包含的保留
    expect(existsSync(seededFileMid)).toBe(false);
    expect(existsSync(seededFileHead)).toBe(false);
    expect(existsSync(keptFile)).toBe(true);
  });

  it('DELETE 时传别的后缀只删那个后缀（两次造数互不误伤）', async () => {
    const usersA = await AdminTestService.seed(seedBodySchema.parse({ users: [{ username: `${PREFIX}one` }] }), 1);
    const usersB = await AdminTestService.seed(seedBodySchema.parse({ users: [{ username: 'other_x_one' }] }), 1);

    const deleted = await AdminTestService.clearSeeded(PREFIX);
    expect(deleted.users).toBe(1);

    expect(await getUser(usersA.users[0])).toBeUndefined();
    expect(await getUser(usersB.users[0])).toBeTruthy();
  });
});

/** 辅助：直接建一个用户并返回行（不经造数接口） */
async function createRawUser(username: string): Promise<{ id: number; username: string }> {
  const [id] = await db('users').insert({
    username,
    password: 'raw-hash-not-real',
    role: 'user',
    status: 'active',
    credits: 99,
    api_key: `raw-key-${Math.random().toString(36).slice(2)}`,
    created_at: new Date(),
    updated_at: new Date(),
  });
  return { id: Number(id), username };
}
