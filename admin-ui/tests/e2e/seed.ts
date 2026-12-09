import type { APIRequestContext } from '@playwright/test';

export type SeedData = {
  users?: Array<{
    username: string;
    password?: string;
    role?: 'admin' | 'user';
    status?: 'active' | 'inactive' | 'suspended';
    credits?: number;
    email?: string;
    created_at?: string;
  }>;
  machines?: Array<{
    id?: string;
    hostname: string;
    ip: string;
    status?: 'online' | 'offline';
    instance_count?: number;
    max_instances?: number;
    last_seen?: string;
    cpu_usage?: number;
    memory_usage?: number;
  }>;
  sessions?: Array<{
    user_id: number;
    machine_id?: string;
    port?: number | null;
    status: string;
    start_time?: string;
    end_time?: string;
    created_at?: string;
    last_activity?: string;
    duration?: number;
    credits_used?: number;
    error_message?: string;
    options?: unknown;
    screenshot_url?: string | null;
  }>;
  creditHistory?: Array<{
    user_id: number;
    action: 'recharge' | 'use' | 'refund';
    amount: number;
    balance_after: number;
    description?: string;
    created_at?: string;
  }>;
  operationLogs?: Array<{
    action: string;
    admin_id?: number;
    target_user_id?: number;
    details?: unknown;
    created_at?: string;
  }>;
};

/** 各类数据新建后的 id，顺序与入参一致 */
export type SeedResult = {
  users: number[];
  machines: string[];
  sessions: string[];
  creditHistory: number[];
  operationLogs: number[];
};

export const DEFAULT_SEED_PREFIX = 'e2e_';

/** 默认数据集里普通用户的密码 */
const USER_PASSWORD = 'E2eUserPass123';

type ApiEnvelope<T> = {
  success?: boolean;
  data?: T;
  error?: string;
  message?: string;
};

/** 用管理员账号登录（把 Cookie 种到这个请求上下文上） */
export async function loginAsAdmin(
  request: APIRequestContext,
  account: { username: string; password: string }
): Promise<void> {
  if (!account.password) {
    throw new Error('缺少管理员密码：请通过环境变量 ADMIN_E2E_PASSWORD 传入');
  }
  const response = await request.post('/api/auth/session', {
    data: { username: account.username, password: account.password },
  });
  if (!response.ok()) {
    const text = await response.text().catch(() => '');
    throw new Error(`管理员登录失败（HTTP ${response.status()}）：${text}`);
  }
}

export async function seed(request: APIRequestContext, data: SeedData): Promise<SeedResult> {
  const response = await request.post('/api/admin/test/seed', { data });
  if (!response.ok()) {
    const text = await response.text().catch(() => '');
    throw new Error(`造数接口失败（HTTP ${response.status()}）：${text}`);
  }
  const body = (await response.json()) as ApiEnvelope<SeedResult>;
  if (!body.data) {
    throw new Error(`造数接口响应缺少 data 字段：${JSON.stringify(body)}`);
  }
  return body.data;
}

export async function clearSeeded(request: APIRequestContext, prefix: string = DEFAULT_SEED_PREFIX): Promise<void> {
  const response = await request.delete(`/api/admin/test/seed?prefix=${encodeURIComponent(prefix)}`);
  if (!response.ok()) {
    const text = await response.text().catch(() => '');
    throw new Error(`清理测试数据失败（HTTP ${response.status()}）：${text}`);
  }
}

export type DefaultDatasetResult = {
  prefix: string;
  users: {
    activePrimary: { id: number; username: string; password: string; email: string };
    activeSecondary: { id: number; username: string; password: string; email: string };
    inactiveUser: { id: number; username: string; password: string };
    zeroCreditsUser: { id: number; username: string; password: string };
    specialCharUser: { id: number; username: string; password: string; email: string };
    chineseUser: { id: number; username: string; password: string };
  };
  /** includeLive=false 时三个 id 都是空串 */
  machines: {
    onlineId: string;
    onlineHostname: string;
    busyId: string;
    busyHostname: string;
    offlineId: string;
    offlineHostname: string;
  };
  /** includeLive=false 时所有 id 都是空串 */
  sessions: {
    createdId: string;
    connectedId: string;
    disconnectedId: string;
    completedIds: string[];
    errorId: string;
    expiredId: string;
  };
  uploadedFiles: string[];
};

/** 造数造出来的普通用户 */
export type SeedUser = { id: number; username: string; password: string };

/** 机器 + 会话这一份「活数据」：会被后端定时巡检改写（在线机器被标离线、活跃会话被结算） */
export type LiveDatasetCore = {
  prefix: string;
  machines: DefaultDatasetResult['machines'];
  sessions: DefaultDatasetResult['sessions'];
};

export type LiveDatasetResult = LiveDatasetCore & { user: SeedUser | null };

type IsoAgo = (ms: number) => string;
const ONE_MINUTE = 60_000;
const ONE_HOUR = 3_600_000;
const ONE_DAY = 86_400_000;

/** 默认数据集的 6 个普通用户（含已停用、0 积分、中文名、含 `<b>&"` 特殊字符用于转义验证） */
function defaultUsers(prefix: string, isoAgo: IsoAgo): NonNullable<SeedData['users']> {
  return [
    {
      username: `${prefix}alice`,
      password: USER_PASSWORD,
      role: 'user',
      status: 'active',
      credits: 500,
      email: `${prefix}alice@example.com`,
      created_at: isoAgo(5 * ONE_DAY),
    },
    {
      username: `${prefix}bob`,
      password: USER_PASSWORD,
      role: 'user',
      status: 'active',
      credits: 240,
      email: `${prefix}bob@example.com`,
      created_at: isoAgo(4 * ONE_DAY),
    },
    {
      username: `${prefix}disabled`,
      password: USER_PASSWORD,
      role: 'user',
      status: 'inactive',
      credits: 80,
      email: `${prefix}disabled@example.com`,
      created_at: isoAgo(3 * ONE_DAY),
    },
    {
      username: `${prefix}zero`,
      password: USER_PASSWORD,
      role: 'user',
      status: 'active',
      credits: 0,
      created_at: isoAgo(2 * ONE_DAY),
    },
    {
      username: `${prefix}xss_<b>&"`,
      password: USER_PASSWORD,
      role: 'user',
      status: 'active',
      credits: 120,
      email: `${prefix}special@example.com`,
      created_at: isoAgo(ONE_DAY),
    },
    {
      username: `${prefix}测试用户`,
      password: USER_PASSWORD,
      role: 'user',
      status: 'active',
      credits: 300,
      email: `${prefix}cn@example.com`,
      created_at: isoAgo(6 * ONE_HOUR),
    },
  ];
}

/**
 * 默认数据集的 3 台机器：在线、繁忙（实例占满）、离线。
 * lastSeenNow=true（现造的活数据）时两台在线机器的 last_seen 取「此刻」：
 * 仪表盘统计接口会用 last_seen 重建后端内存里的机器心跳，造完数据调一次，点数巡检就会给这台机器留 90 秒重连窗口（见 monitor-guard.ts）。
 */
function defaultMachines(prefix: string, isoAgo: IsoAgo, lastSeenNow = false): NonNullable<SeedData['machines']> {
  return [
    {
      hostname: `${prefix}node-online`,
      ip: '192.0.2.11',
      status: 'online',
      instance_count: 2,
      max_instances: 10,
      cpu_usage: 32,
      memory_usage: 45,
      last_seen: lastSeenNow ? isoAgo(0) : isoAgo(ONE_MINUTE),
    },
    {
      hostname: `${prefix}node-busy`,
      ip: '192.0.2.12',
      status: 'online',
      instance_count: 10,
      max_instances: 10,
      cpu_usage: 91,
      memory_usage: 84,
      last_seen: lastSeenNow ? isoAgo(0) : isoAgo(2 * ONE_MINUTE),
    },
    {
      hostname: `${prefix}node-offline`,
      ip: '192.0.2.13',
      status: 'offline',
      instance_count: 0,
      max_instances: 8,
      cpu_usage: 0,
      memory_usage: 0,
      last_seen: isoAgo(15 * ONE_MINUTE),
    },
  ];
}

/**
 * 默认数据集的 8 条会话：覆盖 6 种状态（created / connected / disconnected / completed / error / expired），
 * 跨 3 个用户、3 台机器和 2 个日期。顺序即返回的 id 顺序：
 * connected、created、disconnected、completed ×3、error、expired
 */
function defaultSessions(
  isoAgo: IsoAgo,
  users: { primaryId: number; secondaryId: number; chineseId: number },
  machines: { onlineId: string; busyId: string }
): NonNullable<SeedData['sessions']> {
  return [
    {
      user_id: users.primaryId,
      machine_id: machines.onlineId,
      port: 9222,
      status: 'connected',
      start_time: isoAgo(12 * ONE_MINUTE),
      created_at: isoAgo(12 * ONE_MINUTE),
      last_activity: isoAgo(ONE_MINUTE),
      duration: 720,
      credits_used: 12,
      options: { viewport: { width: 1280, height: 720 }, timezone: 'Asia/Shanghai' },
    },
    {
      user_id: users.secondaryId,
      machine_id: machines.onlineId,
      port: 9223,
      status: 'created',
      start_time: isoAgo(30_000),
      created_at: isoAgo(30_000),
      last_activity: isoAgo(15_000),
      duration: 30,
      credits_used: 1,
    },
    {
      user_id: users.primaryId,
      machine_id: machines.busyId,
      port: 9224,
      status: 'disconnected',
      start_time: isoAgo(2 * ONE_HOUR),
      created_at: isoAgo(2 * ONE_HOUR),
      last_activity: isoAgo(30 * ONE_MINUTE),
      duration: 1800,
      credits_used: 30,
    },
    {
      user_id: users.primaryId,
      machine_id: machines.onlineId,
      status: 'completed',
      start_time: isoAgo(5 * ONE_HOUR),
      end_time: isoAgo(4 * ONE_HOUR),
      created_at: isoAgo(5 * ONE_HOUR),
      last_activity: isoAgo(4 * ONE_HOUR),
      duration: 3600,
      credits_used: 60,
    },
    {
      user_id: users.secondaryId,
      machine_id: machines.busyId,
      status: 'completed',
      start_time: isoAgo(ONE_DAY + 2 * ONE_HOUR),
      end_time: isoAgo(ONE_DAY + ONE_HOUR),
      created_at: isoAgo(ONE_DAY + 2 * ONE_HOUR),
      last_activity: isoAgo(ONE_DAY + ONE_HOUR),
      duration: 3600,
      credits_used: 50,
    },
    {
      user_id: users.chineseId,
      machine_id: machines.onlineId,
      status: 'completed',
      start_time: isoAgo(ONE_DAY + 5 * ONE_HOUR),
      end_time: isoAgo(ONE_DAY + 4 * ONE_HOUR),
      created_at: isoAgo(ONE_DAY + 5 * ONE_HOUR),
      last_activity: isoAgo(ONE_DAY + 4 * ONE_HOUR),
      duration: 1500,
      credits_used: 25,
    },
    {
      user_id: users.primaryId,
      machine_id: machines.busyId,
      status: 'error',
      start_time: isoAgo(3 * ONE_HOUR),
      end_time: isoAgo(3 * ONE_HOUR - 45_000),
      created_at: isoAgo(3 * ONE_HOUR),
      last_activity: isoAgo(3 * ONE_HOUR - 45_000),
      duration: 45,
      credits_used: 0,
      error_message: 'Browser launch failed: <b>bold</b> & "quote"',
    },
    {
      user_id: users.secondaryId,
      status: 'expired',
      start_time: isoAgo(2 * ONE_DAY),
      end_time: isoAgo(2 * ONE_DAY - 600_000),
      created_at: isoAgo(2 * ONE_DAY),
      last_activity: isoAgo(2 * ONE_DAY - 600_000),
      duration: 600,
      credits_used: 10,
    },
  ];
}

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0X8AAAAASUVORK5CYII=';

/** 上传带前缀的测试文件，确保文件管理页与清理接口都覆盖真实落盘文件 */
export async function uploadSeedFile(
  request: APIRequestContext,
  filename: string,
  mimeType: string,
  buffer: Buffer
): Promise<string> {
  const response = await request.post('/api/files/upload', {
    multipart: {
      file: {
        name: filename,
        mimeType,
        buffer,
      },
    },
  });
  if (!response.ok()) {
    const text = await response.text().catch(() => '');
    throw new Error(`上传测试文件 ${filename} 失败（HTTP ${response.status()}）：${text}`);
  }
  const body = (await response.json()) as ApiEnvelope<{ savedFilename?: string; filename?: string }>;
  return body.data?.savedFilename ?? body.data?.filename ?? filename;
}

/**
 * 只造「在线机器 + 六种状态的会话」这一份活数据（3 台机器、8 条会话，两次请求完成，不扣在断言的时间预算里）。
 *
 * 后端定时巡检会改写它们（见 monitor-guard.ts），所以依赖在线机器 / 活跃会话的断言要用它在用例内现造现清。
 * - 不传 userIds：现造 1 个普通用户 `${prefix}alice`，8 条会话都记在这个用户名下；
 * - 传 userIds：按 [主用户, 次用户, 中文用户] 的顺序挂到已有用户上，不再造用户。
 */
export async function seedLiveDataset(
  request: APIRequestContext,
  options: { prefix: string }
): Promise<LiveDatasetCore & { user: SeedUser }>;
export async function seedLiveDataset(
  request: APIRequestContext,
  options: { prefix: string; userIds: [number, number, number] }
): Promise<LiveDatasetCore & { user: null }>;
export async function seedLiveDataset(
  request: APIRequestContext,
  options: { prefix: string; userIds?: [number, number, number] }
): Promise<LiveDatasetResult> {
  const prefix = options.prefix;
  const now = Date.now();
  const isoAgo: IsoAgo = (ms) => new Date(now - ms).toISOString();

  const sharedIds = options.userIds;
  const base = await seed(request, {
    ...(sharedIds
      ? {}
      : {
          users: [
            {
              username: `${prefix}alice`,
              password: USER_PASSWORD,
              role: 'user' as const,
              status: 'active' as const,
              credits: 500,
              email: `${prefix}alice@example.com`,
            },
          ],
        }),
    machines: defaultMachines(prefix, isoAgo, true),
  });

  const primaryId = sharedIds ? sharedIds[0] : (base.users[0] ?? 0);
  const secondaryId = sharedIds ? sharedIds[1] : primaryId;
  const chineseId = sharedIds ? sharedIds[2] : primaryId;
  const [onlineId = '', busyId = ''] = base.machines;

  const dependent = await seed(request, {
    sessions: defaultSessions(isoAgo, { primaryId, secondaryId, chineseId }, { onlineId, busyId }),
  });

  const [connectedId = '', createdId = '', disconnectedId = '', ...rest] = dependent.sessions;

  return {
    prefix,
    user: sharedIds ? null : { id: primaryId, username: `${prefix}alice`, password: USER_PASSWORD },
    machines: {
      onlineId,
      onlineHostname: `${prefix}node-online`,
      busyId,
      busyHostname: `${prefix}node-busy`,
      offlineId: base.machines[2] ?? '',
      offlineHostname: `${prefix}node-offline`,
    },
    sessions: {
      connectedId,
      createdId,
      disconnectedId,
      completedIds: rest.slice(0, 3),
      errorId: rest[3] ?? '',
      expiredId: rest[4] ?? '',
    },
  };
}

/**
 * 构造符合 03-验收标准/00-全局.md 第 3.2 节的完整默认测试数据集：
 * - 普通用户 6 个（含已停用、0 积分、中文名、含 `<b>&"` 特殊字符用于转义验证）
 * - 机器 3 台（在线、繁忙、离线）+ 会话 8 条 —— includeLive=false 时不造这一部分，
 *   需要时用 seedLiveDataset 在用例内现造（它们会被后端巡检改写）
 * - 积分流水（每主用户 ≥ 3 条，覆盖 recharge/use/refund）
 * - 操作日志 10 条（含含 HTML 标签的 details 验证纯文本转义）
 * - 上传文件 2 个（PNG + TXT）
 */
export async function seedDefaultDataset(
  request: APIRequestContext,
  options?: { prefix?: string; includeFiles?: boolean; includeLive?: boolean }
): Promise<DefaultDatasetResult> {
  const prefix = options?.prefix ?? DEFAULT_SEED_PREFIX;
  const includeLive = options?.includeLive !== false;
  const now = Date.now();
  const isoAgo: IsoAgo = (ms) => new Date(now - ms).toISOString();

  const users = defaultUsers(prefix, isoAgo);
  const userAndMachineSeed = await seed(
    request,
    includeLive ? { users, machines: defaultMachines(prefix, isoAgo) } : { users }
  );

  const [primaryId = 0, secondaryId = 0, inactiveId = 0, zeroId = 0, specialId = 0, chineseId = 0] =
    userAndMachineSeed.users;
  const [onlineMachineId = '', busyMachineId = '', offlineMachineId = ''] = userAndMachineSeed.machines;

  const activePrimaryUsername = `${prefix}alice`;
  const activeSecondaryUsername = `${prefix}bob`;
  const zeroCreditsUsername = `${prefix}zero`;
  const specialUsername = `${prefix}xss_<b>&"`;
  const chineseUsername = `${prefix}测试用户`;

  const dependentSeed = await seed(request, {
    ...(includeLive
      ? {
          sessions: defaultSessions(
            isoAgo,
            { primaryId, secondaryId, chineseId },
            { onlineId: onlineMachineId, busyId: busyMachineId }
          ),
        }
      : {}),
    creditHistory: [
      {
        user_id: primaryId,
        action: 'recharge',
        amount: 600,
        balance_after: 600,
        description: `${prefix} 初始充值`,
        created_at: isoAgo(4 * ONE_DAY),
      },
      {
        user_id: primaryId,
        action: 'use',
        amount: 120,
        balance_after: 480,
        description: `${prefix} 会话计费消耗`,
        created_at: isoAgo(ONE_DAY),
      },
      {
        user_id: primaryId,
        action: 'refund',
        amount: 20,
        balance_after: 500,
        description: `${prefix} 异常会话退款`,
        created_at: isoAgo(2 * ONE_HOUR),
      },
      {
        user_id: secondaryId,
        action: 'recharge',
        amount: 300,
        balance_after: 300,
        description: `${prefix} 初始充值`,
        created_at: isoAgo(3 * ONE_DAY),
      },
      {
        user_id: secondaryId,
        action: 'use',
        amount: 70,
        balance_after: 230,
        description: `${prefix} 会话扣费`,
        created_at: isoAgo(ONE_DAY),
      },
      {
        user_id: secondaryId,
        action: 'refund',
        amount: 10,
        balance_after: 240,
        description: `${prefix} 扣费返还`,
        created_at: isoAgo(3 * ONE_HOUR),
      },
    ],
    operationLogs: [
      {
        action: 'CREATE_USER',
        target_user_id: primaryId,
        details: { username: activePrimaryUsername },
        created_at: isoAgo(5 * ONE_DAY),
      },
      {
        action: 'CREATE_USER',
        target_user_id: secondaryId,
        details: { username: activeSecondaryUsername },
        created_at: isoAgo(4 * ONE_DAY),
      },
      {
        action: 'RECHARGE_CREDITS',
        target_user_id: primaryId,
        details: { amount: 600 },
        created_at: isoAgo(4 * ONE_DAY - ONE_HOUR),
      },
      {
        action: 'RECHARGE_CREDITS',
        target_user_id: secondaryId,
        details: { amount: 300 },
        created_at: isoAgo(3 * ONE_DAY),
      },
      {
        action: 'UPDATE_USER',
        target_user_id: inactiveId,
        details: { status: 'inactive' },
        created_at: isoAgo(2 * ONE_DAY),
      },
      {
        action: 'CREATE_USER',
        target_user_id: zeroId,
        details: { username: zeroCreditsUsername },
        created_at: isoAgo(2 * ONE_DAY - ONE_HOUR),
      },
      {
        action: 'UPDATE_USER',
        target_user_id: specialId,
        details: { note: '<img src=x onerror=alert(1)>' },
        created_at: isoAgo(ONE_DAY),
      },
      {
        action: 'CREATE_USER',
        target_user_id: chineseId,
        details: { username: chineseUsername },
        created_at: isoAgo(6 * ONE_HOUR),
      },
      {
        action: 'RELEASE_SESSION',
        target_user_id: primaryId,
        details: { reason: 'timeout' },
        created_at: isoAgo(2 * ONE_HOUR),
      },
      {
        action: 'RESTART_MACHINE',
        target_user_id: primaryId,
        details: { hostname: `${prefix}node-online` },
        created_at: isoAgo(ONE_HOUR),
      },
    ],
  });

  const uploadedFiles: string[] = [];
  if (options?.includeFiles !== false) {
    uploadedFiles.push(
      await uploadSeedFile(request, `${prefix}sample.png`, 'image/png', Buffer.from(TINY_PNG_BASE64, 'base64')),
      await uploadSeedFile(request, `${prefix}readme.txt`, 'text/plain', Buffer.from('e2e test file content\n', 'utf8'))
    );
  }

  const [
    connectedId = '',
    createdId = '',
    disconnectedId = '',
    completed1 = '',
    completed2 = '',
    completed3 = '',
    errorId = '',
    expiredId = '',
  ] = includeLive ? dependentSeed.sessions : [];

  return {
    prefix,
    users: {
      activePrimary: {
        id: primaryId,
        username: activePrimaryUsername,
        password: USER_PASSWORD,
        email: `${prefix}alice@example.com`,
      },
      activeSecondary: {
        id: secondaryId,
        username: activeSecondaryUsername,
        password: USER_PASSWORD,
        email: `${prefix}bob@example.com`,
      },
      inactiveUser: { id: inactiveId, username: `${prefix}disabled`, password: USER_PASSWORD },
      zeroCreditsUser: { id: zeroId, username: zeroCreditsUsername, password: USER_PASSWORD },
      specialCharUser: {
        id: specialId,
        username: specialUsername,
        password: USER_PASSWORD,
        email: `${prefix}special@example.com`,
      },
      chineseUser: { id: chineseId, username: chineseUsername, password: USER_PASSWORD },
    },
    machines: {
      onlineId: onlineMachineId,
      onlineHostname: `${prefix}node-online`,
      busyId: busyMachineId,
      busyHostname: `${prefix}node-busy`,
      offlineId: offlineMachineId,
      offlineHostname: `${prefix}node-offline`,
    },
    sessions: {
      createdId,
      connectedId,
      disconnectedId,
      completedIds: [completed1, completed2, completed3],
      errorId,
      expiredId,
    },
    uploadedFiles,
  };
}
