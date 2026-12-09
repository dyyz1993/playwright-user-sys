import type { APIRequestContext } from '@playwright/test';
import {
  clearSeeded,
  seed,
  seedLiveDataset,
  type LiveDatasetCore,
  type LiveDatasetResult,
  type SeedUser,
} from './seed';

/**
 * 「在线机器 / 活跃会话」造数的巡检护栏
 *
 * 真后端有一组定时巡检会改写造出来的在线机器和活跃会话（机器是假的，没有 gRPC 连接）：
 * - 点数巡检每 5 秒一轮（manager/app.ts 的 startCreditsMonitor(5000)）：没有真实连接的机器上的
 *   created / connected 会话被结算成 error。实测造数后 3.6～5.0 秒内必被结算；
 *   但机器「最近 90 秒内有心跳」（machine-offline.service.ts 的 RECONNECT_GRACE_MS）时只排期、不当轮结算。
 * - 机器巡检每 30 秒一轮、每 10 轮（5 分钟）强制核对一次：库里在线但没有真实连接的机器被标成离线。
 * 这些定时器都在 startManager() 里先后脚创建，相位相同（都落在同一个 5 秒刻度上）。
 *
 * 护栏做两件事：
 * 1. 刻度对齐：先造一条探针会话并轮询到它被结算（= 刚过了一个刻度），紧接着造正式数据并执行断言段。
 *    断言段只要落在相邻两个刻度之间，就不可能撞上任何一轮巡检（机器状态也就不会被 5 分钟强制核对改写）。
 * 2. 重连窗口：造数后调一次仪表盘统计接口（GET /api/admin/dashboard/stats，等价于有人打开了仪表盘）。
 *    它会用 last_seen 重建后端内存里的机器心跳，而现造的在线机器 last_seen 就是此刻，于是接下来 90 秒
 *    点数巡检只排期不结算——测试机负载高、断言段变慢时，活跃会话也不会在刻度上被结算掉（实测对照：
 *    不调是 1 秒被结算，调了 16 秒内保持活跃）。
 *
 * 管理端启动不足 80 秒时不探测、直接执行（后端自己就处在「只排期」的重连窗口里）。
 *
 * 用法：guard.freshLive(async (live) => { ...依赖在线机器 / 活跃会话的断言... })，
 * 或 guard.fresh((prefix) => 自己的造数函数, async (data) => { ... })。
 * 每次调用都会先清掉本前缀下的旧数据，所以各用例、各断言段之间互不影响。
 */

const PROBE_IP = '192.0.2.250';
const PROBE_POLL_MS = 50;
/** 等一个刻度的上限：比 5 秒周期长得多，周期变了也能量出来 */
const PROBE_WAIT_MS = 12_000;
/** 量不到周期时的兜底值（= startCreditsMonitor(5000)） */
const DEFAULT_TICK_MS = 5_000;
/** 管理端启动不足这么多秒时，造的数据在断言期间一定不会被结算 */
const GRACE_UPTIME_SECONDS = 80;
/** 观测到刻度之后给轮询间隔、接口耗时和定时器抖动留的余量 */
const TICK_MARGIN_MS = 700;
const MAX_ATTEMPTS = 3;
/** 点数巡检周期（毫秒），模块级缓存：同一个 worker 进程里只标定一次（worker 因失败重启后会重新标定） */
let sharedTickPeriodMs: number | null = null;

/** 断言段期间要盯着的造数：拖出安全窗口才失败时，靠它们判断是不是巡检改写造成的 */
export type MonitorWatch = {
  /** 必须保持 created / connected 的会话 */
  sessions?: string[];
  /** 必须保持 online 的机器（只有 5 分钟一次的强制核对会把它们标离线） */
  machines?: string[];
};

type SessionState = { status: string; error_message: string | null };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function readJson<T>(request: APIRequestContext, path: string): Promise<T | null> {
  const response = await request.get(path);
  if (!response.ok()) {
    return null;
  }
  return (await response.json()) as T;
}

async function readSession(request: APIRequestContext, sessionId: string): Promise<SessionState | null> {
  const body = await readJson<{ data?: { status?: string; error_message?: string | null } }>(
    request,
    `/api/admin/sessions/${sessionId}`
  );
  return body?.data?.status ? { status: body.data.status, error_message: body.data.error_message ?? null } : null;
}

async function readMachineStatus(request: APIRequestContext, machineId: string): Promise<string | null> {
  const body = await readJson<{ data?: { status?: string } }>(request, `/api/admin/machines/${machineId}`);
  return body?.data?.status ?? null;
}

async function readUptimeSeconds(request: APIRequestContext): Promise<number | null> {
  const body = await readJson<{ uptime?: number }>(request, '/health');
  return typeof body?.uptime === 'number' ? body.uptime : null;
}

export type MonitorGuardFreshOptions<T> = {
  /** 断言段期间必须保持原状的会话 / 机器；断言段拖出安全窗口才失败时，靠它们判断是不是巡检改写造成的 */
  watch?: (data: T) => MonitorWatch;
};

export type MonitorGuard = {
  /** 本用例专用的造数前缀（现造现清，和别的用例互不影响） */
  readonly prefix: string;
  /**
   * 在两个巡检刻度之间：现造一份数据、刷新重连窗口，然后执行断言段。
   * 断言段拖出安全窗口（约 4.3 秒）时，只有确认是巡检改写了 watch 里的数据才重新对齐重试，否则原样抛出。
   */
  fresh<T>(
    seedData: (prefix: string) => Promise<T>,
    block: (data: T) => Promise<void>,
    options?: MonitorGuardFreshOptions<T>
  ): Promise<T>;
  /**
   * fresh 的快捷方式：现造「1 个普通用户 + 3 台机器 + 六种状态 8 条会话」再执行断言段，
   * 默认盯着 connected / created 两条活跃会话和 online / busy 两台在线机器。
   */
  freshLive(
    block: (data: LiveDatasetCore & { user: SeedUser }) => Promise<void>
  ): Promise<LiveDatasetCore & { user: SeedUser }>;
  /** 删掉本前缀下的全部造数 */
  cleanup(): Promise<void>;
};

export function createMonitorGuard(request: APIRequestContext, prefix: string): MonitorGuard {
  if (!/^[A-Za-z0-9_-]{0,40}$/.test(prefix)) {
    throw new Error(`巡检护栏的前缀只能含字母、数字、下划线和连字符：${prefix}`);
  }

  /** 探针两轮都没被结算：这套后端的巡检不动造数会话，后面的断言段不再探测 */
  let noTicks = false;
  let adminUserId: number | null = null;
  let probeSeq = 0;

  const getAdminUserId = async (): Promise<number> => {
    if (adminUserId !== null) return adminUserId;
    const body = await readJson<{ data?: { user?: { id?: number } } }>(request, '/api/auth/me');
    const id = body?.data?.user?.id;
    if (typeof id !== 'number') {
      throw new Error('巡检护栏取不到当前管理员 ID（GET /api/auth/me）');
    }
    adminUserId = id;
    return id;
  };

  /**
   * 造一条探针会话，等到它被巡检结算为止；返回观测到结算的时刻（performance.now 基准），超时返回 null。
   * 顺带清掉本前缀下的旧造数，所以每段断言开始前列表里只有这一段自己的数据。
   */
  const waitProbeFlip = async (timeoutMs: number): Promise<number | null> => {
    probeSeq += 1;
    const machineId = `${prefix}probe${probeSeq}`;
    const seeded = await seed(request, {
      machines: [{ id: machineId, hostname: machineId, ip: PROBE_IP, status: 'online' }],
      sessions: [
        // 预置 credits_used: 1：会话被结算时按「至少 1 点」算，不会扣点、不会给管理员写积分流水
        { user_id: await getAdminUserId(), machine_id: machineId, status: 'created', credits_used: 1 },
      ],
    });
    const sessionId = seeded.sessions[0] ?? '';
    const startedAt = performance.now();
    let observedAt: number | null = null;
    try {
      while (performance.now() - startedAt < timeoutMs) {
        const session = await readSession(request, sessionId);
        if (session && session.status !== 'created') {
          observedAt = performance.now();
          break;
        }
        await sleep(PROBE_POLL_MS);
      }
    } finally {
      await clearSeeded(request, prefix).catch(() => {});
    }
    return observedAt;
  };

  /** 等到刚过一个巡检刻度。返回 null 表示不需要对齐：管理端还在启动初期，或这套后端的巡检不会结算造数会话 */
  const awaitSafeStart = async (): Promise<{ observedAt: number; periodMs: number } | null> => {
    if (noTicks) {
      return null;
    }
    const uptime = await readUptimeSeconds(request);
    if (uptime !== null && uptime < GRACE_UPTIME_SECONDS) {
      return null;
    }

    // 启动 80～90 秒之间造的探针会赶上重连窗口（只排期不结算），所以最多探两轮
    let observedAt = await waitProbeFlip(PROBE_WAIT_MS);
    if (observedAt === null) {
      observedAt = await waitProbeFlip(PROBE_WAIT_MS);
    }
    if (observedAt === null) {
      noTicks = true;
      return null;
    }

    if (sharedTickPeriodMs === null) {
      // 连续两次结算的间隔就是周期；标定一次够整个 worker 进程用
      const second = await waitProbeFlip(PROBE_WAIT_MS);
      sharedTickPeriodMs = second === null ? DEFAULT_TICK_MS : second - observedAt;
      if (second !== null) {
        observedAt = second;
      }
    }
    return { observedAt, periodMs: sharedTickPeriodMs };
  };

  /** 刷新后端内存里的机器心跳：让接下来的 90 秒点数巡检只排期、不当轮结算（见文件头的「重连窗口」） */
  const refreshReconnectWindow = async (): Promise<void> => {
    const response = await request.get('/api/admin/dashboard/stats');
    if (!response.ok()) {
      throw new Error(`巡检护栏刷新重连窗口失败（GET /api/admin/dashboard/stats HTTP ${response.status()}）`);
    }
  };

  /** watch 里的数据是不是已经被巡检改写：会话被结算成「机器离线」，或在线机器被标成离线 */
  const rewrittenByMonitor = async (watch: MonitorWatch): Promise<boolean> => {
    for (const sessionId of watch.sessions ?? []) {
      const session = await readSession(request, sessionId);
      if (session?.status === 'error' && (session.error_message ?? '').startsWith('机器离线')) {
        return true;
      }
    }
    for (const machineId of watch.machines ?? []) {
      if ((await readMachineStatus(request, machineId)) === 'offline') {
        return true;
      }
    }
    return false;
  };

  const runFresh = async <T>(
    seedData: (prefix: string) => Promise<T>,
    block: (data: T) => Promise<void>,
    options: MonitorGuardFreshOptions<T> = {}
  ): Promise<T> => {
    let lastError: unknown;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const safeStart = await awaitSafeStart();
      // 启动初期不探测，这里兜底清掉上一段留下的数据；对齐路径下 waitProbeFlip 已经清过
      await clearSeeded(request, prefix).catch(() => {});
      const data = await seedData(prefix);
      await refreshReconnectWindow();
      try {
        await block(data);
        return data;
      } catch (error) {
        // 启动初期不对齐；对齐之后，安全窗口内的失败也不可能有巡检刻度 —— 都是真失败
        const safeWindowMs = safeStart ? safeStart.periodMs - TICK_MARGIN_MS : 0;
        if (!safeStart || performance.now() - safeStart.observedAt <= safeWindowMs) {
          throw error;
        }
        // 断言段拖出了安全窗口：只有确认是巡检改写了 watch 里的数据才重试
        if (!(await rewrittenByMonitor(options.watch?.(data) ?? {}))) {
          throw error;
        }
        lastError = error;
        console.warn(
          `[monitor-guard] 断言段拖出安全窗口且数据已被巡检改写，重新对齐后重试（第 ${attempt + 1} 次失败）：${String(error).split('\n')[0]}`
        );
      }
    }
    throw lastError;
  };

  return {
    prefix,
    fresh: runFresh,

    async freshLive(block) {
      return runFresh<LiveDatasetResult>(
        (prefix) => seedLiveDataset(request, { prefix }),
        (data) => block(data as LiveDatasetCore & { user: SeedUser }),
        {
          watch: (data) => ({
            sessions: [data.sessions.connectedId, data.sessions.createdId],
            machines: [data.machines.onlineId, data.machines.busyId],
          }),
        }
      ) as Promise<LiveDatasetCore & { user: SeedUser }>;
    },

    cleanup() {
      return clearSeeded(request, prefix);
    },
  };
}
