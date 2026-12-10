import { promises as fsPromises } from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';

import { db } from '../config/database.js';
import { SessionModel } from '../models/session/index.js';
import { MachineModel } from '../models/machine.model.js';
import { UserModel } from '../models/user.model.js';
import { UserRole, UserStatus } from '@shared/types/index.js';
import { logger } from '@shared/utils/logger.js';
import type {
  SeedBody,
  SeedUserInput,
  SeedMachineInput,
  SeedSessionInput,
  SeedCreditRowInput,
  SeedLogRowInput,
  SeedCloudUsageRowInput,
  SeedCloudReconciliationRowInput,
} from '../schemas/admin-api.schema.js';

/** 造数结果：各类数据新建后的 id，顺序与入参一致 */
export interface SeedResult {
  users: number[];
  machines: string[];
  sessions: string[];
  creditHistory: number[];
  operationLogs: number[];
  cloudUsage: number[];
  cloudReconciliation: number[];
}

/** 清理结果：每类删了多少行（files 是落盘文件个数，不是表行数） */
export interface ClearSeededResult {
  users: number;
  machines: number;
  sessions: number;
  creditHistory: number;
  operationLogs: number;
  files: number;
  cloudUsage: number;
  cloudReconciliation: number;
}

export async function createTestSessions(count: number, userId: number) {
  const sessions: Awaited<ReturnType<typeof SessionModel.create>>[] = [];

  for (let i = 0; i < count; i++) {
    const session = await SessionModel.create({ user_id: userId });
    if (session) {
      sessions.push(session);
    }
  }

  return sessions;
}

export async function createTestMachines(count: number) {
  const machines: Awaited<ReturnType<typeof MachineModel.register>>[] = [];

  for (let i = 0; i < count; i++) {
    const machineId = uuidv4();
    const machine = await MachineModel.register({
      id: machineId,
      hostname: `test-machine-${Date.now()}-${i}`,
      ip: `192.168.1.${100 + i}`,
      grpcPort: 50051 + i,
      proxyPort: 8080 + i,
      maxInstances: 10,
      instanceCount: 0,
    });

    if (machine) {
      machines.push(machine);
    }
  }

  return machines;
}

/** 端到端环境缺省密码：合规（≥8 位）即可，只用于造数用户的哈希输入，不会明文落库 */
function generateSeedPassword(): string {
  return `e2e-${uuidv4()}`;
}

async function seedUser(input: SeedUserInput, ids: number[]): Promise<void> {
  // 用户走现有的创建逻辑（与 POST /api/admin/users 同一条路径）：密码哈希和 API Key 都是真的
  const password = input.password ?? generateSeedPassword();
  const created = await UserModel.create({
    username: input.username,
    password,
    email: input.email ?? undefined,
    role: input.role as UserRole,
    status: input.status as UserStatus,
    credits: input.credits,
  });

  if (!created) {
    throw new Error(`造数用户创建失败: ${input.username}`);
  }

  // UserModel.create 固定写 created_at = now；造数要能指定注册时间，这里单独覆盖
  if (input.created_at) {
    await db('users')
      .where({ id: created.id })
      .update({ created_at: new Date(input.created_at) });
  }

  ids.push(created.id);
}

async function seedMachine(input: SeedMachineInput, ids: string[]): Promise<void> {
  const machineId = input.id ?? uuidv4();

  await db('machines').insert({
    id: machineId,
    hostname: input.hostname,
    ip: input.ip, // NOT NULL 列：schema 层已必填
    cpu_usage: input.cpu_usage,
    memory_usage: input.memory_usage,
    instance_count: input.instance_count,
    max_instances: input.max_instances,
    status: input.status,
    last_seen:
      input.last_seen === undefined ? db.fn.now() : input.last_seen === null ? null : new Date(input.last_seen),
    created_at: new Date(),
    updated_at: new Date(),
  });

  ids.push(machineId);
}

async function seedSession(input: SeedSessionInput, ids: string[]): Promise<void> {
  const sessionId = uuidv4();

  await db('sessions').insert({
    id: sessionId,
    user_id: input.user_id,
    machine_id: input.machine_id ?? null,
    port: input.port ?? null,
    status: input.status,
    options: input.options === undefined ? null : JSON.stringify(input.options),
    // start_time 未给时省略列，交给数据库默认值（now）
    ...(input.start_time ? { start_time: new Date(input.start_time) } : {}),
    end_time: input.end_time ? new Date(input.end_time) : null,
    duration: input.duration,
    credits_used: input.credits_used,
    screenshot_url: input.screenshot_url ?? null,
    last_activity: input.last_activity ? new Date(input.last_activity) : null,
    error_message: input.error_message ?? null,
    created_at: input.created_at ? new Date(input.created_at) : new Date(),
    updated_at: new Date(),
  });

  ids.push(sessionId);
}

async function seedCreditRow(input: SeedCreditRowInput, ids: number[]): Promise<void> {
  const [id] = await db('credit_history').insert({
    user_id: input.user_id,
    action: input.action,
    amount: input.amount,
    balance_after: input.balance_after,
    description: input.description ?? null,
    created_at: input.created_at ? new Date(input.created_at) : new Date(),
    updated_at: new Date(),
  });

  ids.push(Number(id));
}

async function seedLogRow(input: SeedLogRowInput, adminId: number | undefined, ids: number[]): Promise<void> {
  // operation_logs.admin_id 是 NOT NULL：没传 admin_id 的日志行记到当前登录的管理员名下
  const ownerId = input.admin_id ?? adminId;
  if (ownerId === undefined) {
    throw new Error('操作日志缺少 admin_id（未登录且日志行也未指定）');
  }

  const [id] = await db('operation_logs').insert({
    admin_id: ownerId,
    action: input.action,
    details:
      input.details === undefined
        ? null
        : typeof input.details === 'string'
          ? input.details
          : JSON.stringify(input.details),
    target_user_id: input.target_user_id ?? null,
    created_at: input.created_at ? new Date(input.created_at) : new Date(),
    updated_at: new Date(),
  });

  ids.push(Number(id));
}

/** 默认价目种子：与 remote-pricing.model.ts 的内置默认一致的两家，端到端里改价目后用它重置 */
const DEFAULT_CLOUD_PRICING_SEED = [
  {
    provider_kind: 'cloudflare',
    display_name: 'Cloudflare Browser Run',
    currency: 'USD',
    price_per_hour: 0.09,
    billing_increment_seconds: 1,
    free_daily_seconds: 600,
    free_monthly_seconds: null,
    quota_reset_hour_utc: 0,
    daily_budget_seconds: 1800,
    source_url: 'https://developers.cloudflare.com/browser-rendering/platform/pricing/',
    notes: null,
  },
  {
    provider_kind: 'hyperbrowser',
    display_name: 'Hyperbrowser',
    currency: 'USD',
    price_per_hour: 0.1,
    billing_increment_seconds: 1,
    free_daily_seconds: null,
    free_monthly_seconds: null,
    quota_reset_hour_utc: 0,
    daily_budget_seconds: null,
    source_url: null,
    notes: null,
  },
];

async function seedCloudUsageRow(input: SeedCloudUsageRowInput, ids: number[]): Promise<void> {
  const [id] = await db('remote_browser_usage')
    .insert({
      session_id: input.session_id,
      user_id: input.user_id,
      machine_id: input.machine_id ?? null,
      provider: input.provider,
      provider_kind: input.provider_kind,
      provider_session_id: input.provider_session_id ?? null,
      // 缺省值与 seedCloudUsageRowSchema 的 default 保持一致（service 可能被直调，schema 默认不生效）
      scheduling_tier: input.scheduling_tier ?? 'fallback',
      placement: input.placement ?? 'auto',
      started_at: new Date(input.started_at),
      segment_started_at: new Date(input.segment_started_at ?? input.started_at),
      ended_at: input.ended_at === undefined || input.ended_at === null ? null : new Date(input.ended_at),
      duration_seconds: input.duration_seconds ?? 0,
      end_reason: input.end_reason ?? null,
      pricing_id: input.pricing_id ?? null,
      unit_price_per_hour: input.unit_price_per_hour ?? 0.09,
      currency: input.currency ?? 'USD',
      billing_increment_seconds: input.billing_increment_seconds ?? 1,
      free_daily_seconds: input.free_daily_seconds ?? null,
      free_monthly_seconds: input.free_monthly_seconds ?? null,
      quota_reset_hour_utc: input.quota_reset_hour_utc ?? 0,
      billable_seconds: input.billable_seconds ?? 0,
      estimated_cost: input.estimated_cost ?? 0,
      free_quota_seconds: input.free_quota_seconds ?? 0,
      charged_cost: input.charged_cost ?? 0,
    })
    .onConflict('session_id')
    .ignore();
  if (id !== undefined) ids.push(Number(id));
}

async function seedCloudReconciliationRow(input: SeedCloudReconciliationRowInput, ids: number[]): Promise<void> {
  const [id] = await db('remote_usage_reconciliation')
    .insert({
      period: input.period,
      provider_kind: input.provider_kind,
      our_seconds: input.our_seconds,
      our_cost: input.our_cost,
      reported_seconds: input.reported_seconds ?? null,
      reported_cost: input.reported_cost ?? null,
      entered_by: null,
      note: input.note ?? null,
    })
    .onConflict(['period', 'provider_kind'])
    .merge();
  if (id !== undefined) ids.push(Number(id));
}

/** 价目重置为默认种子（upsert：管理员改过之后用例结束后也回到这个基线） */
export async function resetCloudPricingSeed(): Promise<number> {
  let count = 0;
  for (const item of DEFAULT_CLOUD_PRICING_SEED) {
    await db('remote_provider_pricing')
      .insert(item)
      .onConflict('provider_kind')
      .merge();
    count += 1;
  }
  return count;
}

/**
 * 端到端造数：按给定字段原样插入数据，返回各类新建的 id（顺序与入参一致）。
 * 只在 ENABLE_E2E_TEST_ROUTES=true 的环境开放（test.routes.ts 控制注册），字段口径见
 * 03-验收标准/00-全局.md 第 3.2 节。
 */
export async function seed(body: SeedBody, adminId: number | undefined): Promise<SeedResult> {
  const result: SeedResult = {
    users: [],
    machines: [],
    sessions: [],
    creditHistory: [],
    operationLogs: [],
    cloudUsage: [],
    cloudReconciliation: [],
  };

  for (const input of body.users) {
    await seedUser(input, result.users);
  }

  for (const input of body.machines) {
    await seedMachine(input, result.machines);
  }

  for (const input of body.sessions) {
    await seedSession(input, result.sessions);
  }

  for (const input of body.creditHistory) {
    await seedCreditRow(input, result.creditHistory);
  }

  for (const input of body.operationLogs) {
    await seedLogRow(input, adminId, result.operationLogs);
  }

  for (const input of body.cloudUsage) {
    await seedCloudUsageRow(input, result.cloudUsage);
  }

  for (const input of body.cloudReconciliation) {
    await seedCloudReconciliationRow(input, result.cloudReconciliation);
  }

  if (body.cloudPricingReset) {
    await resetCloudPricingSeed();
  }

  return result;
}

/** 删除落盘文件名包含前缀的上传文件，返回删除个数；目录不存在按 0 处理 */
async function deleteSeededUploads(prefix: string): Promise<number> {
  const uploadDir = path.join(process.cwd(), 'data', 'uploads');

  let deleted = 0;
  try {
    const names = await fsPromises.readdir(uploadDir);
    for (const name of names) {
      if (!name.includes(prefix)) continue;
      const filePath = path.join(uploadDir, name);
      const stat = await fsPromises.stat(filePath).catch(() => null);
      if (!stat?.isFile()) continue;
      await fsPromises.unlink(filePath);
      deleted += 1;
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('ENOENT')) {
      logger.warn('造数清理上传文件失败', { error: message });
    }
  }

  return deleted;
}

/**
 * 清理造数接口造出来的数据：只按前缀匹配，绝不删前缀之外的数据。
 * 顺序：先删这些用户的会话、积分流水、操作日志（admin_id / target_user_id 命中的也删；
 * 会话还包括挂在命中机器上的），再删机器和用户，最后删落盘文件名包含前缀的上传文件
 * ——落盘名是「时间戳-随机数-原名」，前缀在中间，不能按「以开头」匹配。
 */
export async function clearSeeded(prefix: string): Promise<ClearSeededResult> {
  const result: ClearSeededResult = {
    users: 0,
    machines: 0,
    sessions: 0,
    creditHistory: 0,
    operationLogs: 0,
    files: 0,
    cloudUsage: 0,
    cloudReconciliation: 0,
  };

  // 前缀匹配用 JS 精确 startsWith，不走 SQL LIKE：LIKE 里 _ / % 是通配符，e2e_ 会误伤 e2ex…
  const allUsers = (await db('users').select('id', 'username')) as Array<{ id: number; username: string }>;
  const userIds = allUsers.filter((user) => user.username.startsWith(prefix)).map((user) => user.id);

  const allMachines = (await db('machines').select('id', 'hostname')) as Array<{ id: string; hostname: string }>;
  const machineIds = allMachines.filter((machine) => machine.hostname.startsWith(prefix)).map((machine) => machine.id);

  // 会话：造数用户的，以及挂在造数机器上的
  // 云端流水：造数用户的，以及挂在造数机器上的
  if (userIds.length > 0 || machineIds.length > 0) {
    result.cloudUsage = await db('remote_browser_usage')
      .where((builder) => {
        if (userIds.length > 0) builder.orWhereIn('user_id', userIds);
        if (machineIds.length > 0) builder.orWhereIn('machine_id', machineIds);
      })
      .del();
  }

  if (userIds.length > 0 || machineIds.length > 0) {
    result.sessions = await db('sessions')
      .where((builder) => {
        if (userIds.length > 0) builder.orWhereIn('user_id', userIds);
        if (machineIds.length > 0) builder.orWhereIn('machine_id', machineIds);
      })
      .del();
  }

  if (userIds.length > 0) {
    result.creditHistory = await db('credit_history').whereIn('user_id', userIds).del();

    result.operationLogs = await db('operation_logs')
      .where((builder) => {
        builder.whereIn('admin_id', userIds).orWhereIn('target_user_id', userIds);
      })
      .del();

    result.users = await db('users').whereIn('id', userIds).del();
  }

  // 云端对账：造数行的 note 固定以造数前缀开头（schema 注释里写明），前缀之外的一律不碰
  const allRecon = (await db('remote_usage_reconciliation').select('id', 'note')) as Array<{
    id: number;
    note: string | null;
  }>;
  const reconIds = allRecon.filter((row) => (row.note ?? '').startsWith(prefix)).map((row) => row.id);
  if (reconIds.length > 0) {
    result.cloudReconciliation = await db('remote_usage_reconciliation').whereIn('id', reconIds).del();
  }

  if (machineIds.length > 0) {
    result.machines = await db('machines').whereIn('id', machineIds).del();
  }

  result.files = await deleteSeededUploads(prefix);

  return result;
}
