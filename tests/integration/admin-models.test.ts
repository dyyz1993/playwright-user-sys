/**
 * 管理端读写模型集成测试：覆盖管理端升级改过的 SQL（读 + 写两条路径）
 *
 * 覆盖的方法：
 * 读：
 *  - SessionModel.paginateSorted（状态 / 搜索（会话 ID 前缀、用户名、邮箱）/ machineId / duration 排序）
 *  - SessionModel.getStats（四计数、积分与时长合计、byUser 分组，ONLY_FULL_GROUP_BY 口径）
 *  - SessionModel.getDetailById（带出用户名与机器三列）
 *  - MachineModel.getAdminList({ search })（含每台机器的活跃会话数）与 getDetailById
 *  - OperationLogModel.paginate（按操作人 / 目标用户 / details 三个方向搜索）
 *  - CreditHistoryModel.findFiltered / countFiltered（action=recharge 同时匹配历史旧值 add、按用户、按日期）
 *  - UserModel.findAll({ search })（存储页的用户搜索，username / email）
 * 写：
 *  - 管理员充值 user.service.addCredits（credit_history + users.credits + balance_after + metadata JSON）
 *  - 批量充值 user.service.batchRecharge（嵌套事务 / 保存点；单用户失败只回滚该用户）
 *  - 建用户 user.service.createUser（初始积分流水 + 操作日志）
 *  - 管理端建机器 MachineModel.register（/api/admin/machines 创建接口调用的模型方法）
 *
 * ⚠️ 这些模型的方法多数把异常吞掉（catch 里打日志后 return [] / 0），SQL 报错不会抛出来。
 * 所以每个用例都先造数、再断言具体数字和字段，并配一条独立简单查询对照，不能只断言「不抛」。
 *
 * 本文件只在 MySQL 上跑（CI 的 mysql:8.0 与 mysql:5.7 两条腿）。beforeAll 里会检查
 * VERSION() 与 @@sql_mode：sql_mode 不含 ONLY_FULL_GROUP_BY 时直接失败——那种库证明不了
 * 聚合查询的合规性；再用一条故意不合规的聚合查询确认数据库真的会拒绝（错误码 1055 / 1140）。
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { v4 as uuidv4 } from 'uuid';

describe('管理端读写模型集成测试（升级改过的 SQL）', () => {
  let db: any;
  let SessionModel: any;
  let UserModel: any;
  let MachineModel: any;
  let CreditHistoryModel: any;
  let OperationLogModel: any;
  let SessionStatus: any;
  let addCredits: any;
  let batchRecharge: any;
  let createUser: any;
  let createTestUser: any;
  let createTestAdmin: any;
  let createTestMachine: any;
  let clearTables: any;

  /** JSON 列读出来可能是对象（mysql2 自动解析）或字符串，统一解析成对象再断言 */
  function parseJsonColumn(value: unknown): any {
    if (value === null || value === undefined) return null;
    if (Buffer.isBuffer(value)) return JSON.parse(value.toString('utf8'));
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  }

  /** 直接往 sessions 插一行（造历史数据用，字段可控），返回会话 id */
  async function insertSession(overrides: Record<string, unknown>): Promise<string> {
    const id = uuidv4();
    const now = new Date();
    await db('sessions').insert({
      id,
      user_id: overrides.user_id,
      machine_id: overrides.machine_id ?? null,
      port: overrides.port ?? 5000,
      status: overrides.status ?? SessionStatus.CREATED,
      start_time: overrides.start_time ?? now,
      end_time: overrides.end_time ?? null,
      duration: overrides.duration ?? 0,
      credits_used: overrides.credits_used ?? 0,
      created_at: overrides.created_at ?? now,
      updated_at: now,
    });
    return id;
  }

  function daysAgo(days: number, hour = 12): Date {
    const d = new Date();
    d.setDate(d.getDate() - days);
    d.setHours(hour, 0, 0, 0);
    return d;
  }

  beforeAll(async () => {
    const dbModule = await import('../../src/config/database.js');
    db = dbModule.db;
    const { initDatabase } = dbModule;
    const { runMigrations } = await import('../../src/models/migrations.js');
    const sessionModule = await import('../../src/models/session/index.js');
    SessionModel = sessionModule.SessionModel;
    const userModule = await import('../../src/models/user.model.js');
    UserModel = userModule.UserModel;
    const machineModule = await import('../../src/models/machine.model.js');
    MachineModel = machineModule.MachineModel;
    const creditHistoryModule = await import('../../src/models/credit-history.model.js');
    CreditHistoryModel = creditHistoryModule.CreditHistoryModel;
    const operationLogModule = await import('../../src/models/operation-log.model.js');
    OperationLogModel = operationLogModule.OperationLogModel;
    const typesModule = await import('../../src/shared/types/index.js');
    SessionStatus = typesModule.SessionStatus;
    const userServiceModule = await import('../../src/services/user.service.js');
    addCredits = userServiceModule.addCredits;
    batchRecharge = userServiceModule.batchRecharge;
    createUser = userServiceModule.createUser;
    const factoriesModule = await import('../helpers/factories.js');
    createTestUser = factoriesModule.createTestUser;
    createTestAdmin = factoriesModule.createTestAdmin;
    createTestMachine = factoriesModule.createTestMachine;
    const databaseHelperModule = await import('../helpers/database.js');
    clearTables = databaseHelperModule.clearTables;

    await initDatabase();
    await runMigrations();
    await clearTables('operation_logs', 'credit_history', 'sessions', 'machines', 'users');

    // ============ 防呆：证明这条腿跑在带 ONLY_FULL_GROUP_BY 的 MySQL 上 ============
    let info: any;
    try {
      const [rows] = await db.raw('SELECT VERSION() AS version, @@sql_mode AS sql_mode');
      info = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
    } catch (error: any) {
      throw new Error(
        `防呆失败：读不到 VERSION()/@@sql_mode，本文件只支持 MySQL（CI 两条腿都是 MySQL）。原始错误: ${error?.message}`
      );
    }

    const version = String(info?.version ?? '');
    const sqlMode = String(info?.sql_mode ?? '');
    console.log(`[防呆] 目标数据库: MySQL ${version}`);
    console.log(`[防呆] sql_mode: ${sqlMode}`);

    expect(version, `目标库不是 MySQL 5.7/8.0（实际 VERSION()=${version}），这条腿证明不了生产兼容性`).toMatch(
      /^(5\.7|8\.0)\.\d+/
    );
    expect(
      sqlMode,
      `sql_mode 里没有 ONLY_FULL_GROUP_BY（实际: ${sqlMode}），聚合查询的合规性证明不了，先修测试库配置`
    ).toContain('ONLY_FULL_GROUP_BY');
    expect(
      sqlMode,
      `sql_mode 里没有 STRICT_TRANS_TABLES（实际: ${sqlMode}），批量充值的溢出用例依赖严格模式`
    ).toContain('STRICT_TRANS_TABLES');

    // 故意不合规的聚合查询：选了未分组的列又带 COUNT、没有 GROUP BY，数据库必须拒绝
    let violation: any = null;
    try {
      await db.raw('SELECT id, COUNT(*) AS cnt FROM sessions');
    } catch (error: any) {
      violation = error;
    }
    expect(violation, '数据库没有拒绝不带 GROUP BY 的非聚合列查询，ONLY_FULL_GROUP_BY 没生效').toBeTruthy();
    const isGroupByViolation =
      violation.errno === 1055 ||
      violation.errno === 1140 ||
      String(violation.code ?? '').includes('WRONG_FIELD_WITH_GROUP');
    expect(
      isGroupByViolation,
      `违规查询的报错不是 only_full_group_by 类错误（errno=${violation.errno}, code=${violation.code}）`
    ).toBe(true);
    console.log(`[防呆] 违规聚合查询被正确拒绝 (errno=${violation.errno})，库确实在 ONLY_FULL_GROUP_BY 下工作`);
  });

  afterAll(async () => {
    await clearTables('operation_logs', 'credit_history', 'sessions', 'machines', 'users');
  });

  beforeEach(async () => {
    await clearTables('operation_logs', 'credit_history', 'sessions', 'machines', 'users');
  });

  // ==========================================================================
  // 写路径
  // ==========================================================================

  it('管理员充值: credit_history 多一行、users.credits 加对、balance_after 对、metadata 以合法 JSON 存进 JSON 列', async () => {
    const admin = await createTestAdmin({});
    const user = await createTestUser({ credits: 100 });

    const updated = await addCredits(user.id, 50, admin.id, '季度补贴');
    expect(updated).toBeTruthy();
    expect(Number(updated.credits)).toBe(150);

    // 流水：独立 count 对照 + 字段断言
    const historyCount = await db('credit_history').where({ user_id: user.id }).count('id as count').first();
    expect(Number(historyCount.count)).toBe(1);

    const history = await db('credit_history').where({ user_id: user.id }).first();
    expect(history.action).toBe('recharge');
    expect(Number(history.amount)).toBe(50);
    expect(Number(history.balance_after)).toBe(150);
    expect(history.description).toBe('季度补贴');

    // metadata 进了 JSON 列，读回来是合法 JSON 且字段完整（admin_id 是 number，JSON 往返后仍是）
    const metadata = parseJsonColumn(history.metadata);
    expect(metadata).toEqual({ type: 'recharge', admin_id: admin.id, reason: '季度补贴' });

    // 操作日志也落了一行
    const oplog = await db('operation_logs').where({ admin_id: admin.id, action: '添加点数' }).first();
    expect(oplog).toBeTruthy();
    expect(Number(oplog.target_user_id)).toBe(user.id);
    const oplogDetails = parseJsonColumn(oplog.details);
    expect(Number(oplogDetails.amount)).toBe(50);
    expect(oplogDetails.username).toBe(user.username);
  });

  it('批量充值: 多个用户都写进去、余额各自加对', async () => {
    const admin = await createTestAdmin({});
    const users = [
      await createTestUser({ credits: 100 }),
      await createTestUser({ credits: 200 }),
      await createTestUser({ credits: 0 }),
    ];

    const result = await batchRecharge(
      users.map((u: any) => u.id),
      30,
      admin.id,
      '批量补贴'
    );

    expect(result.recharged.sort((a: number, b: number) => a - b)).toEqual(users.map((u: any) => u.id));
    expect(result.failed).toEqual([]);

    // 余额各自加对（独立查询 users 表对照）
    const balances = await db('users')
      .whereIn(
        'id',
        users.map((u: any) => u.id)
      )
      .orderBy('id');
    expect(Number(balances[0].credits)).toBe(130);
    expect(Number(balances[1].credits)).toBe(230);
    expect(Number(balances[2].credits)).toBe(30);

    // 每人一条 recharge 流水，balance_after 是各自的充值后余额
    const history = await db('credit_history')
      .whereIn(
        'user_id',
        users.map((u: any) => u.id)
      )
      .orderBy('user_id');
    expect(history).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      expect(history[i].action).toBe('recharge');
      expect(Number(history[i].amount)).toBe(30);
      expect(Number(history[i].balance_after)).toBe(Number(balances[i].credits));
      const metadata = parseJsonColumn(history[i].metadata);
      expect(metadata.type).toBe('batch_recharge');
    }

    // 操作日志也是每人一条
    const oplogs = await db('operation_logs').where({ admin_id: admin.id, action: '批量充值' });
    expect(oplogs).toHaveLength(3);
  });

  it('批量充值: 单个用户失败只跳过那一个，前后用户照常入账（保存点行为实测）', async () => {
    const admin = await createTestAdmin({});
    const before = await createTestUser({ credits: 100 });
    // 造一个充值后必然溢出 INT 上限的用户：credit_history.balance_after 是 INT 列，
    // 写流水时严格模式报 Out of range（errno 1264），走真正的 SQL 失败路径（而不是「用户不存在」的业务跳过）
    const overflow = await createTestUser({ credits: 2147483640 });
    const ghostId = 999999999; // 不存在的用户
    const after = await createTestUser({ credits: 100 });

    const result = await batchRecharge([before.id, overflow.id, ghostId, after.id], 30, admin.id, '失败观察');

    // 失败的用户被收进 failed，成功的用户不受影响（实测行为：单用户失败只回滚/跳过该用户，不是整批回滚）
    expect(result.recharged.sort((a: number, b: number) => a - b)).toEqual([before.id, after.id].sort((a, b) => a - b));
    const failedIds = result.failed.map((f: any) => f.userId);
    expect(failedIds).toContain(overflow.id);
    expect(failedIds).toContain(ghostId);
    expect(result.failed.find((f: any) => f.userId === ghostId).error).toContain('用户不存在');

    // 成功的两个用户余额和流水都在
    const beforeRow = await db('users').where({ id: before.id }).first();
    const afterRow = await db('users').where({ id: after.id }).first();
    expect(Number(beforeRow.credits)).toBe(130);
    expect(Number(afterRow.credits)).toBe(130);
    const successHistory = await db('credit_history')
      .whereIn('user_id', [before.id, after.id])
      .count('id as count')
      .first();
    expect(Number(successHistory.count)).toBe(2);

    // 溢出用户：流水一行都没有（保存点把它那笔回滚干净），余额保持原值
    const overflowRow = await db('users').where({ id: overflow.id }).first();
    expect(Number(overflowRow.credits)).toBe(2147483640);
    const overflowHistory = await db('credit_history').where({ user_id: overflow.id }).count('id as count').first();
    expect(Number(overflowHistory.count)).toBe(0);

    // 操作日志只有成功用户的
    const oplogs = await db('operation_logs').where({ admin_id: admin.id, action: '批量充值' });
    expect(oplogs.map((row: any) => Number(row.target_user_id)).sort((a: number, b: number) => a - b)).toEqual(
      [before.id, after.id].sort((a, b) => a - b)
    );
  });

  it('建用户: users 行字段齐全、初始积分流水（action=recharge）与操作日志都落库', async () => {
    const admin = await createTestAdmin({});
    const username = `svc-create-${Date.now()}`;

    const created = await createUser(
      { username, password: 'password123', credits: 25, email: 'svc-create@example.com' },
      admin.id
    );
    expect(created).toBeTruthy();

    const row = await db('users').where({ id: created.id }).first();
    expect(row.username).toBe(username);
    expect(row.email).toBe('svc-create@example.com');
    expect(Number(row.credits)).toBe(25);
    expect(row.role).toBe('user');
    expect(row.status).toBe('active');
    expect(row.api_key).toBeTruthy();

    // 初始积分流水
    const history = await db('credit_history').where({ user_id: created.id }).first();
    expect(history.action).toBe('recharge');
    expect(Number(history.amount)).toBe(25);
    expect(Number(history.balance_after)).toBe(25);
    const metadata = parseJsonColumn(history.metadata);
    expect(metadata).toEqual({ type: 'initial_credits', admin_id: admin.id });

    // 操作日志（带 target_user_id）
    const oplog = await db('operation_logs').where({ admin_id: admin.id, action: '创建用户' }).first();
    expect(oplog).toBeTruthy();
    expect(Number(oplog.target_user_id)).toBe(created.id);
  });

  it('管理端建机器: register 落行字段齐全（等价 /api/admin/machines 创建接口的模型调用）', async () => {
    const machineId = uuidv4();
    const machine = await MachineModel.register({
      id: machineId,
      hostname: 'adm-batch-01',
      ip: '198.51.100.41',
      grpcPort: 51001,
      proxyPort: 51002,
      maxInstances: 6,
      instanceCount: 0,
      // 管理员手动添加的机器还没有机器端连上来：初始 offline
      status: 'offline',
    });
    expect(machine).toBeTruthy();
    expect(machine.id).toBe(machineId);

    const row = await db('machines').where({ id: machineId }).first();
    expect(row.hostname).toBe('adm-batch-01');
    expect(row.ip).toBe('198.51.100.41');
    expect(Number(row.grpc_port)).toBe(51001);
    expect(Number(row.proxy_port)).toBe(51002);
    expect(Number(row.max_instances)).toBe(6);
    expect(Number(row.instance_count)).toBe(0);
    expect(row.status).toBe('offline');

    const detail = await MachineModel.getDetailById(machineId);
    expect(detail).toBeTruthy();
    expect(detail.activeSessions).toBe(0);
    expect(detail.healthStatus).toBe('offline');
  });

  // ==========================================================================
  // 读路径
  // ==========================================================================

  it('SessionModel.paginateSorted: 状态筛选（active/ended/error）的条数与 total 对得上', async () => {
    const u1 = await createTestUser({});
    const u2 = await createTestUser({});
    const m1 = await createTestMachine();

    await insertSession({ user_id: u1.id, machine_id: m1.id, status: SessionStatus.CREATED });
    await insertSession({ user_id: u1.id, machine_id: m1.id, status: SessionStatus.CONNECTED });
    await insertSession({
      user_id: u1.id,
      machine_id: m1.id,
      status: SessionStatus.DISCONNECTED,
      duration: 300,
      credits_used: 5,
    });
    await insertSession({
      user_id: u2.id,
      machine_id: m1.id,
      status: SessionStatus.EXPIRED,
      duration: 60,
      credits_used: 1,
    });
    await insertSession({
      user_id: u2.id,
      machine_id: m1.id,
      status: SessionStatus.ERROR,
      duration: 30,
      credits_used: 1,
    });

    // 独立对照的计数
    const countByStatuses = async (statuses: string[]): Promise<number> => {
      const row = await db('sessions').whereIn('status', statuses).count('id as count').first();
      return Number(row.count);
    };

    const active = await SessionModel.paginateSorted(1, 10, { filters: { status: 'active' } });
    expect(active.total).toBe(2);
    expect(active.items).toHaveLength(2);
    expect(await countByStatuses([SessionStatus.CREATED, SessionStatus.CONNECTED])).toBe(2);

    const ended = await SessionModel.paginateSorted(1, 10, { filters: { status: 'ended' } });
    expect(ended.total).toBe(2);
    expect(ended.items).toHaveLength(2);
    expect(await countByStatuses([SessionStatus.DISCONNECTED, SessionStatus.EXPIRED, SessionStatus.COMPLETED])).toBe(2);

    const errorOnly = await SessionModel.paginateSorted(1, 10, { filters: { status: 'error' } });
    expect(errorOnly.total).toBe(1);
    expect(errorOnly.items).toHaveLength(1);
    expect(errorOnly.items[0].status).toBe(SessionStatus.ERROR);
  });

  it('SessionModel.paginateSorted: 搜索三个方向（会话 ID 前缀 / 用户名 / 邮箱）', async () => {
    const u1 = await createTestUser({
      username: `reader-u1-${Date.now()}`,
      email: `plain-mail-${Date.now()}@example.com`,
    });
    const u2 = await createTestUser({
      username: `plain-u2-${Date.now()}`,
      email: `reader-find-${Date.now()}@example.com`,
    });
    const m1 = await createTestMachine();

    const s1 = await insertSession({ user_id: u1.id, machine_id: m1.id, status: SessionStatus.CREATED });
    await insertSession({ user_id: u1.id, machine_id: m1.id, status: SessionStatus.CONNECTED });
    await insertSession({
      user_id: u1.id,
      machine_id: m1.id,
      status: SessionStatus.DISCONNECTED,
      duration: 300,
      credits_used: 5,
    });
    await insertSession({
      user_id: u2.id,
      machine_id: m1.id,
      status: SessionStatus.DISCONNECTED,
      duration: 120,
      credits_used: 2,
    });

    // 方向一：会话 ID 前缀
    const byIdPrefix = await SessionModel.paginateSorted(1, 10, { filters: { search: s1.slice(0, 8) } });
    expect(byIdPrefix.total).toBe(1);
    expect(byIdPrefix.items).toHaveLength(1);
    expect(byIdPrefix.items[0].id).toBe(s1);

    // 方向二：用户名包含
    const byUsername = await SessionModel.paginateSorted(1, 10, { filters: { search: 'reader-u1' } });
    expect(byUsername.total).toBe(3);
    expect(byUsername.items).toHaveLength(3);
    for (const item of byUsername.items) {
      expect(item.user_id).toBe(u1.id);
    }

    // 方向三：邮箱包含
    const byEmail = await SessionModel.paginateSorted(1, 10, { filters: { search: 'reader-find' } });
    expect(byEmail.total).toBe(1);
    expect(byEmail.items).toHaveLength(1);
    expect(byEmail.items[0].user_id).toBe(u2.id);
    expect(byEmail.items[0].username).toBe(u2.username);
  });

  it('SessionModel.paginateSorted: machineId 筛选与 duration 排序，total 与独立计数一致', async () => {
    const u1 = await createTestUser({});
    const m1 = await createTestMachine();
    const m2 = await createTestMachine();

    await insertSession({ user_id: u1.id, machine_id: m1.id, status: SessionStatus.CONNECTED, duration: 0 });
    await insertSession({
      user_id: u1.id,
      machine_id: m1.id,
      status: SessionStatus.DISCONNECTED,
      duration: 300,
      credits_used: 5,
    });
    await insertSession({
      user_id: u1.id,
      machine_id: m2.id,
      status: SessionStatus.DISCONNECTED,
      duration: 120,
      credits_used: 2,
    });
    await insertSession({
      user_id: u1.id,
      machine_id: m2.id,
      status: SessionStatus.ERROR,
      duration: 30,
      credits_used: 1,
    });

    const machineOnly = await SessionModel.paginateSorted(1, 10, { filters: { machineId: m2.id } });
    expect(machineOnly.total).toBe(2);
    expect(machineOnly.items).toHaveLength(2);
    const machineCount = await db('sessions').where({ machine_id: m2.id }).count('id as count').first();
    expect(Number(machineCount.count)).toBe(2);

    const asc = await SessionModel.paginateSorted(1, 10, { sort: 'duration', order: 'asc' });
    expect(asc.total).toBe(4);
    expect(Number(asc.items[0].duration)).toBe(0);
    // 排序单调不减（同一排序值之间的次序不约束）
    for (let i = 1; i < asc.items.length; i++) {
      expect(Number(asc.items[i].duration)).toBeGreaterThanOrEqual(Number(asc.items[i - 1].duration));
    }

    const desc = await SessionModel.paginateSorted(1, 10, { sort: 'duration', order: 'desc' });
    expect(Number(desc.items[0].duration)).toBe(300);

    // total 与独立全量计数一致
    const allRows = await SessionModel.paginateSorted(1, 10, {});
    const totalCount = await db('sessions').count('id as count').first();
    expect(allRows.total).toBe(Number(totalCount.count));
    expect(allRows.items).toHaveLength(4);
  });

  it('SessionModel.getStats: 四个计数、积分与时长合计、byUser 分组（ONLY_FULL_GROUP_BY 口径）', async () => {
    const u1 = await createTestUser({});
    const u2 = await createTestUser({});
    const m1 = await createTestMachine();

    // u1: active 2（credits 0）；ended 1（duration 300, credits 5）
    await insertSession({ user_id: u1.id, machine_id: m1.id, status: SessionStatus.CREATED });
    await insertSession({ user_id: u1.id, machine_id: m1.id, status: SessionStatus.CONNECTED });
    await insertSession({
      user_id: u1.id,
      machine_id: m1.id,
      status: SessionStatus.DISCONNECTED,
      duration: 300,
      credits_used: 5,
    });
    // u2: ended 2（120+60, credits 2+1）；error 1（30, credits 1）
    await insertSession({
      user_id: u2.id,
      machine_id: m1.id,
      status: SessionStatus.DISCONNECTED,
      duration: 120,
      credits_used: 2,
    });
    await insertSession({
      user_id: u2.id,
      machine_id: m1.id,
      status: SessionStatus.EXPIRED,
      duration: 60,
      credits_used: 1,
    });
    await insertSession({
      user_id: u2.id,
      machine_id: m1.id,
      status: SessionStatus.ERROR,
      duration: 30,
      credits_used: 1,
    });

    const stats = await SessionModel.getStats();

    expect(stats.total).toBe(6);
    expect(stats.active).toBe(2);
    expect(stats.ended).toBe(3);
    expect(stats.error).toBe(1);
    expect(stats.totalCreditsUsed).toBe(9);
    expect(stats.totalDuration).toBe(510);
    expect(stats.avgDuration).toBe(85); // round(510 / 6)

    // 独立对照：简单聚合各算一遍
    const creditsSum = await db('sessions').sum('credits_used as total').first();
    const durationSum = await db('sessions').sum('duration as total').first();
    expect(stats.totalCreditsUsed).toBe(Number(creditsSum.total));
    expect(stats.totalDuration).toBe(Number(durationSum.total));

    // byUser：每用户的会话数、消耗、用户名（分组列只有 user_id，username 用 MAX 取）
    expect(stats.byUser).toHaveLength(2);
    const u1Stats = stats.byUser.find((row: any) => row.user_id === u1.id);
    const u2Stats = stats.byUser.find((row: any) => row.user_id === u2.id);
    expect(u1Stats).toBeTruthy();
    expect(u2Stats).toBeTruthy();
    expect(u1Stats.username).toBe(u1.username);
    expect(u2Stats.username).toBe(u2.username);
    expect(u1Stats.sessionCount).toBe(3);
    expect(u1Stats.creditsUsed).toBe(5);
    expect(u2Stats.sessionCount).toBe(3);
    expect(u2Stats.creditsUsed).toBe(4);
    // 平票按 user_id 升序
    expect(stats.byUser[0].user_id).toBe(u1.id);
  });

  it('SessionModel.getDetailById: 带出用户名与机器三列', async () => {
    const user = await createTestUser({});
    const machine = await createTestMachine();

    const sessionId = await insertSession({
      user_id: user.id,
      machine_id: machine.id,
      status: SessionStatus.CONNECTED,
      duration: 120,
      credits_used: 2,
    });

    const detail = await SessionModel.getDetailById(sessionId);
    expect(detail).toBeTruthy();
    expect(detail.id).toBe(sessionId);
    expect(detail.username).toBe(user.username);
    expect(detail.machine_name).toBe(machine.hostname);
    expect(detail.machine_ip).toBe(machine.ip);
    expect(detail.machine_proxy_port).toBe(machine.proxyPort);
    expect(Number(detail.duration)).toBe(120);
  });

  it('MachineModel.getAdminList: search 命中主机名与 IP、活跃会话数按 machine_id 分组正确；getDetailById 与列表口径一致', async () => {
    const m1 = await createTestMachine({ hostname: 'alpha-node', ip: '192.0.2.11', status: 'online' });
    const m2 = await createTestMachine({ hostname: 'beta-node', ip: '192.0.2.22', status: 'online' });
    const m3 = await createTestMachine({ hostname: 'gamma-node', ip: '192.0.2.33', status: 'offline' });
    const user = await createTestUser({});

    // m1: 2 个进行中 + 1 个已结束；m2: 1 个进行中；m3: 无
    await insertSession({ user_id: user.id, machine_id: m1.id, status: SessionStatus.CREATED });
    await insertSession({ user_id: user.id, machine_id: m1.id, status: SessionStatus.CONNECTED });
    await insertSession({
      user_id: user.id,
      machine_id: m1.id,
      status: SessionStatus.DISCONNECTED,
      duration: 60,
      credits_used: 1,
    });
    await insertSession({ user_id: user.id, machine_id: m2.id, status: SessionStatus.CONNECTED });

    const list = await MachineModel.getAdminList();
    expect(list).toHaveLength(3);
    // 按 hostname 升序
    expect(list.map((item: any) => item.hostname)).toEqual(['alpha-node', 'beta-node', 'gamma-node']);
    const m1Item = list.find((item: any) => item.id === m1.id);
    const m2Item = list.find((item: any) => item.id === m2.id);
    const m3Item = list.find((item: any) => item.id === m3.id);
    expect(m1Item.activeSessions).toBe(2); // created + connected，已结束的不算
    expect(m2Item.activeSessions).toBe(1);
    expect(m3Item.activeSessions).toBe(0);

    // search 按主机名
    const byHostname = await MachineModel.getAdminList({ search: 'alpha-node' });
    expect(byHostname).toHaveLength(1);
    expect(byHostname[0].id).toBe(m1.id);

    // search 按 IP
    const byIp = await MachineModel.getAdminList({ search: '192.0.2.22' });
    expect(byIp).toHaveLength(1);
    expect(byIp[0].id).toBe(m2.id);

    // 详情与列表同一口径
    const m1Detail = await MachineModel.getDetailById(m1.id);
    expect(m1Detail.activeSessions).toBe(m1Item.activeSessions);
    expect(m1Detail.status).toBe('online'); // instance_count 0 < max_instances 10
    expect(m1Detail.healthStatus).toBe('healthy');

    const m3Detail = await MachineModel.getDetailById(m3.id);
    expect(m3Detail.status).toBe('offline');
    expect(m3Detail.healthStatus).toBe('offline');
  });

  it('OperationLogModel.paginate: search 按操作人 / 目标用户 / details 三个方向，total 与条数一致', async () => {
    // createTestAdmin 会强制覆盖 username，这里要固定的用户名，直接用 createTestUser 传 admin 角色
    const adminA = await createTestUser({ username: `oplog-a-${Date.now()}`, role: 'admin' });
    const adminB = await createTestUser({ username: `oplog-b-${Date.now()}`, role: 'admin' });
    const target = await createTestUser({ username: `oplog-target-${Date.now()}` });
    const unique = `${Date.now()}`;

    await OperationLogModel.create({
      admin_id: adminA.id,
      action: '添加点数',
      details: { amount: 50, reason: `oplog-vip-${unique}` },
      target_user_id: target.id,
    });
    await OperationLogModel.create({
      admin_id: adminB.id,
      action: '删除用户',
      details: { username: target.username },
      target_user_id: target.id,
    });
    await OperationLogModel.create({
      admin_id: adminA.id,
      action: '添加机器',
      details: { hostname: `oplog-host-${unique}` },
    });
    await OperationLogModel.create({
      admin_id: adminB.id,
      action: '导出用户',
      details: { format: 'csv' },
    });

    // 方向一：按操作人
    const byAdmin = await OperationLogModel.paginate(1, 10, { search: adminA.username });
    expect(byAdmin.total).toBe(2);
    expect(byAdmin.items).toHaveLength(2);
    for (const item of byAdmin.items) {
      expect(item.username).toBe(adminA.username);
    }

    // 方向二：按目标用户
    const byTarget = await OperationLogModel.paginate(1, 10, { search: 'oplog-target' });
    expect(byTarget.total).toBe(2);
    expect(byTarget.items).toHaveLength(2);
    for (const item of byTarget.items) {
      expect(Number(item.target_user_id)).toBe(target.id);
    }

    // 方向三：按 details 内容（大小写不敏感：传大写也要命中 LOWER 后的 details）
    const byDetails = await OperationLogModel.paginate(1, 10, { search: `OPLOG-HOST-${unique}` });
    expect(byDetails.total).toBe(1);
    expect(byDetails.items).toHaveLength(1);
    expect(byDetails.items[0].action).toBe('添加机器');

    // 无搜索全量
    const all = await OperationLogModel.paginate(1, 10, {});
    expect(all.total).toBe(4);
    expect(all.items).toHaveLength(4);

    // 对照独立计数
    const totalCount = await db('operation_logs').count('id as count').first();
    expect(all.total).toBe(Number(totalCount.count));
  });

  it('CreditHistoryModel.findFiltered/countFiltered: action=recharge 同时匹配旧值 add、按用户、按日期', async () => {
    const u1 = await createTestUser({});
    const u2 = await createTestUser({});
    const now = new Date();

    // u1: 旧值 add（3 天前）、新值 recharge（今天）、use（今天）；u2: recharge（今天）
    await db('credit_history').insert({
      user_id: u1.id,
      action: 'add',
      amount: 200,
      balance_after: 200,
      description: '历史充值(旧值)',
      metadata: null,
      created_at: daysAgo(3),
      updated_at: daysAgo(3),
    });
    await db('credit_history').insert({
      user_id: u1.id,
      action: 'recharge',
      amount: 50,
      balance_after: 250,
      description: '管理员充值',
      metadata: null,
      created_at: now,
      updated_at: now,
    });
    await db('credit_history').insert({
      user_id: u1.id,
      action: 'use',
      amount: 10,
      balance_after: 240,
      description: '会话消耗',
      metadata: null,
      created_at: now,
      updated_at: now,
    });
    await db('credit_history').insert({
      user_id: u2.id,
      action: 'recharge',
      amount: 30,
      balance_after: 30,
      description: '管理员充值',
      metadata: null,
      created_at: now,
      updated_at: now,
    });

    // action=recharge 同时匹配历史旧值 add：u1 的 add + u1/u2 的 recharge = 3 行
    const rechargeAll = await CreditHistoryModel.findFiltered({
      limit: 10,
      offset: 0,
      filters: { action: 'recharge' },
    });
    expect(rechargeAll).toHaveLength(3);
    expect(await CreditHistoryModel.countFiltered({ action: 'recharge' })).toBe(3);
    const addPlusRecharge = await db('credit_history')
      .whereIn('action', ['recharge', 'add'])
      .count('id as count')
      .first();
    expect(Number(addPlusRecharge.count)).toBe(3);
    // 带出用户名（leftJoin users）
    for (const row of rechargeAll) {
      expect(row.username).toBeTruthy();
    }

    // 按用户
    const u1All = await CreditHistoryModel.findFiltered({ limit: 10, offset: 0, filters: { userId: u1.id } });
    expect(u1All).toHaveLength(3);
    for (const row of u1All) {
      expect(row.user_id).toBe(u1.id);
      expect(row.username).toBe(u1.username);
    }
    expect(await CreditHistoryModel.countFiltered({ userId: u1.id })).toBe(3);

    // 用户 + action 组合
    const u1Recharge = await CreditHistoryModel.findFiltered({
      limit: 10,
      offset: 0,
      filters: { userId: u1.id, action: 'recharge' },
    });
    expect(u1Recharge).toHaveLength(2);
    expect(await CreditHistoryModel.countFiltered({ userId: u1.id, action: 'recharge' })).toBe(2);

    const u1Use = await CreditHistoryModel.findFiltered({
      limit: 10,
      offset: 0,
      filters: { userId: u1.id, action: 'use' },
    });
    expect(u1Use).toHaveLength(1);
    expect(u1Use[0].action).toBe('use');

    // 按日期窗口：只看 3 天前那天 → 只有旧值 add 那行（endDate 会补到当天 23:59:59.999）
    const day3 = daysAgo(3);
    const dateWindow = await CreditHistoryModel.findFiltered({
      limit: 10,
      offset: 0,
      filters: { startDate: new Date(day3.getFullYear(), day3.getMonth(), day3.getDate(), 0, 0, 0), endDate: day3 },
    });
    expect(dateWindow).toHaveLength(1);
    expect(dateWindow[0].action).toBe('add');

    // 最近 2 天 → 3 行（今天的都算，3 天前的 add 不算）
    const recent = await CreditHistoryModel.findFiltered({
      limit: 10,
      offset: 0,
      filters: { startDate: daysAgo(2, 0) },
    });
    expect(recent).toHaveLength(3);
    expect(await CreditHistoryModel.countFiltered({ startDate: daysAgo(2, 0) })).toBe(3);
  });

  it('UserModel.findAll: 存储页的用户搜索按用户名与邮箱命中，total 与 totalPages 一致', async () => {
    const ts = Date.now();
    await createTestUser({ username: `store-alice-${ts}`, email: `alice-mail-${ts}@example.com` });
    await createTestUser({ username: `store-bob-${ts}`, email: `bob-${ts}@example.com` });
    await createTestUser({ username: `carol-${ts}`, email: `carol-${ts}@example.com` });

    // 按用户名
    const byUsername = await UserModel.findAll({ page: '1', limit: '10', search: `store-alice-${ts}` });
    expect(byUsername.total).toBe(1);
    expect(byUsername.items).toHaveLength(1);
    expect(byUsername.items[0].username).toBe(`store-alice-${ts}`);
    expect(byUsername.totalPages).toBe(1);

    // 用户名前缀命中两个
    const byPrefix = await UserModel.findAll({ page: '1', limit: '10', search: 'store-' });
    expect(byPrefix.total).toBe(2);
    expect(byPrefix.items).toHaveLength(2);

    // 按邮箱
    const byEmail = await UserModel.findAll({ page: '1', limit: '10', search: `alice-mail-${ts}` });
    expect(byEmail.total).toBe(1);
    expect(byEmail.items[0].email).toBe(`alice-mail-${ts}@example.com`);

    // 无搜索全量
    const all = await UserModel.findAll({ page: '1', limit: '10' });
    expect(all.total).toBe(3);
    expect(all.items).toHaveLength(3);
    expect(all.totalPages).toBe(1);
  });
});
