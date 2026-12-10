import { db } from '../config/database.js';
import {
  MachineInfo,
  PaginationQuery,
  PaginatedResponse,
  SessionStatus,
  SCHEDULING_TIERS,
  TIER_ORDER,
} from '@shared/types/index.js';
import type { RemoteProviderDescriptor, SchedulingTier } from '@shared/types/index.js';
import type { MachineRow } from '@shared/types/tables.js';
import { env } from '../config/env.js';
import { logger } from '@shared/utils/logger.js';
import { getLastHeartbeatAt } from '../services/machine-heartbeat-tracker.service.js';
import { machineBreaker } from '../services/machine-circuit-breaker.service.js';
import { recordOverloadOutcome } from '../services/capacity-stats.service.js';

function mapMachineRow(machine: MachineRow): MachineInfo {
  return {
    id: machine.id,
    hostname: machine.hostname,
    ip: machine.ip,
    grpcPort: machine.grpc_port ?? undefined,
    proxyPort: machine.proxy_port ?? undefined,
    // 截图回源用的健康端口；旧行 / 没自报过为 null
    healthPort: machine.health_port ?? null,
    cpuUsage: machine.cpu_usage,
    memoryUsage: machine.memory_usage,
    diskUsage: machine.disk_usage,
    instanceCount: machine.instance_count,
    maxInstances: machine.max_instances,
    status: machine.status as MachineInfo['status'],
    // 默认值兜底：ensureColumns 补列后旧行的列值由 DB 默认值填充，但防御性地容忍空串 / NULL
    backendType: (machine.backend_type === 'remote' ? 'remote' : 'local') as MachineInfo['backendType'],
    schedulingTier: (SCHEDULING_TIERS as readonly string[]).includes(machine.scheduling_tier)
      ? (machine.scheduling_tier as SchedulingTier)
      : 'primary',
    remoteProviders: parseRemoteProviders(machine.remote_providers),
    lastSeen: new Date(machine.last_seen),
  };
}

/** remote_providers 列是 JSON 文本；解析失败按没有 provider 处理（不影响机器本身的功能） */
function parseRemoteProviders(raw: string | null | undefined): RemoteProviderDescriptor[] | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return null;
    }
    return parsed.filter(
      (item): item is RemoteProviderDescriptor =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>).name === 'string' &&
        typeof (item as Record<string, unknown>).kind === 'string' &&
        typeof (item as Record<string, unknown>).maxConcurrent === 'number'
    );
  } catch {
    return null;
  }
}

/**
 * 有容量的机器全部处于启动失败熔断冷却。
 * 这时直接拒绝本次分配，不像负载过滤那样回退：回退等于每个请求都再去那台机器上等一次
 * 启动超时（单机部署时熔断形同虚设），还会在它上面继续堆启动失败的进程。
 */
export class AllMachinesTrippedError extends Error {
  /** 距离最早一台候选机器冷却结束的时间（毫秒） */
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super(`所有机器都在启动失败熔断冷却中，约 ${Math.max(1, Math.ceil(retryAfterMs / 1000))} 秒后重试`);
    this.name = 'AllMachinesTrippedError';
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * 只看指标数值：cpu / memory 超过阈值返回原因（如 `cpu 96%, memory 93.2%`），否则返回空串。
 * 刚好等于阈值不算超。不传阈值时用 env 的默认阈值（调用时读取）。
 * 指标是否新鲜由调用方判断（分配时看心跳追踪器；心跳路径的读数本身就是刚到的）。
 */
export function describeMetricOverload(
  cpuUsage: number,
  memoryUsage: number,
  thresholds: { cpuThreshold: number; memoryThreshold: number } = {
    cpuThreshold: env.MACHINE_CPU_OVERLOAD_THRESHOLD,
    memoryThreshold: env.MACHINE_MEMORY_OVERLOAD_THRESHOLD,
  }
): string {
  const reasons: string[] = [];
  if (cpuUsage > thresholds.cpuThreshold) {
    reasons.push(`cpu ${cpuUsage}%`);
  }
  if (memoryUsage > thresholds.memoryThreshold) {
    reasons.push(`memory ${memoryUsage}%`);
  }
  return reasons.join(', ');
}

/**
 * 有容量的机器全部 CPU / 内存超阈值（issue #100）。
 * 以前这种情况回退成「按实例数挑一台照常分配」，理由是不因为负载保护而拒绝服务；但做这个改动时的生产调研里，
 * 有一台小内存机器的内存读数长期在 92~94%，回退等于把新会话继续压到已经过载的机器上，拖慢它上面所有会话，还容易触发启动超时。
 * 现在默认直接拒绝（调用方回 503 + Retry-After），由 MACHINE_REJECT_WHEN_OVERLOADED=false 一键恢复旧行为。
 * 与熔断不同，过载读数是会自己回落的，所以重试时间给固定值而不是按冷却期推算。
 */
export class AllMachinesOverloadedError extends Error {
  /** 过载的候选机器 id */
  readonly machineIds: string[];
  /** 每台机器的过载原因，如 `cpu 96%, memory 93.2%` */
  readonly reasons: Record<string, string>;
  /** 建议调用方多久后重试（毫秒） */
  readonly retryAfterMs = 30000;

  constructor(machineIds: string[], reasons: Record<string, string>) {
    const sortedIds = [...machineIds].sort();
    const detail = sortedIds.map((id) => `${id} (${reasons[id] ?? '未知原因'})`).join(', ');
    super(`所有 ${sortedIds.length} 台有容量的机器都过载，请稍后再试: ${detail}`);
    this.name = 'AllMachinesOverloadedError';
    // 按 id 排序：候选顺序会随实例数变化，日志 / 错误文案要稳定可比
    this.machineIds = [...machineIds].sort();
    this.reasons = reasons;
  }
}

export interface CreateMachineInput {
  id: string;
  hostname: string;
  ip: string;
  grpcPort?: number;
  proxyPort?: number;
  /** 机器自报的健康检查端口（截图回源用）；没报传 null（回源回落 9100） */
  healthPort?: number | null;
  maxInstances?: number;
  instanceCount?: number;
  /** 新记录的初始状态：管理员手动添加传 offline（还没有机器端连上来），机器端自注册走默认 online */
  status?: MachineInfo['status'];
  /** 机器类型（机器端注册自报；不传按 local 落库默认值） */
  backendType?: MachineInfo['backendType'];
  /** 首次注册的档位：云端网关写 fallback，其它情况不传（走列默认 primary） */
  schedulingTier?: SchedulingTier;
  /** 云端网关自报的 provider 列表（已序列化的 JSON 文本）；本地机器传 null */
  remoteProvidersJson?: string | null;
}

export interface UpdateMachineInput {
  hostname?: string;
  ip?: string;
  grpcPort?: number;
  proxyPort?: number;
  /** 健康检查端口（截图回源用）：机器端自报了才写，重新注册不冲掉已有值 */
  healthPort?: number | null;
  // 统一使用 camelCase，Model 层负责转换为 snake_case
  cpuUsage?: number;
  memoryUsage?: number;
  diskUsage?: number;
  instanceCount?: number;
  maxInstances?: number;
  status?: 'online' | 'offline' | 'busy';
  lastSeen?: Date;
  /** 调度档位：只有管理接口和首次注册会写；机器端重新注册不碰它（管理员改过的不能被冲掉） */
  schedulingTier?: SchedulingTier;
  /** 机器类型与自报 provider 列表：只由机器端注册写；管理接口不收这两个字段（机器自报为准） */
  backendType?: MachineInfo['backendType'];
  remoteProvidersJson?: string | null;
}

/**
 * 管理后台机器列表项：字段口径与 GET /api/admin/machines/{id} 的详情一致，
 * 差别只有两处——端口未配置时是 null（详情里是可选、键可缺省），status 是推导后的展示状态。
 */
export interface AdminMachineListItem {
  id: string;
  hostname: string;
  ip: string;
  grpcPort: number | null;
  proxyPort: number | null;
  cpuUsage: number;
  memoryUsage: number;
  diskUsage: number;
  instanceCount: number;
  maxInstances: number;
  status: 'online' | 'offline' | 'busy';
  backendType: MachineInfo['backendType'];
  schedulingTier: SchedulingTier;
  remoteProviders: RemoteProviderDescriptor[] | null;
  lastSeen: Date;
  activeSessions: number;
  healthStatus: 'healthy' | 'warning' | 'offline' | 'unknown';
}

export class MachineModel {
  // 注册新机器
  static async register(data: CreateMachineInput): Promise<MachineInfo | null> {
    const exists = await db('machines').where({ id: data.id }).first();

    if (exists) {
      // 如果机器已存在，则更新状态。backend_type / remote_providers 只在机器端自报了才覆盖：
      // 旧机器端（不带 remote_backend）重新注册时不能改动已有的机器类型。
      // health_port 同口径：自报了才覆盖，没报（null）不冲掉已有值
      const updateFields: Record<string, unknown> = {
        hostname: data.hostname,
        ip: data.ip,
        grpc_port: data.grpcPort,
        proxy_port: data.proxyPort,
        status: 'online',
        last_seen: db.fn.now(),
        updated_at: new Date(),
      };
      if (data.backendType !== undefined) {
        updateFields.backend_type = data.backendType;
      }
      if (data.remoteProvidersJson !== undefined) {
        updateFields.remote_providers = data.remoteProvidersJson;
      }
      if (data.healthPort) {
        updateFields.health_port = data.healthPort;
      }
      await db('machines').where({ id: data.id }).update(updateFields);
    } else {
      // 创建新机器记录
      await db('machines').insert({
        id: data.id,
        hostname: data.hostname,
        ip: data.ip,
        grpc_port: data.grpcPort,
        proxy_port: data.proxyPort,
        health_port: data.healthPort ?? null,
        instance_count: data.instanceCount || 0,
        max_instances: data.maxInstances || 10,
        status: data.status ?? 'online',
        // 云端网关第一次注册默认兜底档；不传走列默认 primary
        backend_type: data.backendType ?? 'local',
        scheduling_tier: data.schedulingTier ?? 'primary',
        remote_providers: data.remoteProvidersJson ?? null,
        last_seen: db.fn.now(),
        created_at: new Date(),
        updated_at: new Date(),
      });
    }

    return this.findById(data.id);
  }

  // 通过 ID 查找机器
  static async findById(id: string): Promise<MachineInfo | null> {
    const machine = await db('machines').where({ id }).first();
    if (!machine) return null;
    return mapMachineRow(machine);
  }

  // 更新机器状态
  static async update(id: string, data: UpdateMachineInput): Promise<MachineInfo | null> {
    // 将 camelCase (API 层) 转换为 snake_case (数据库层)
    const updateData: Record<string, unknown> = {
      hostname: data.hostname,
      ip: data.ip,
      // camelCase → snake_case 转换
      cpu_usage: data.cpuUsage,
      memory_usage: data.memoryUsage,
      disk_usage: data.diskUsage,
      instance_count: data.instanceCount,
      max_instances: data.maxInstances,
      status: data.status,
      last_seen: data.lastSeen || new Date(),
      updated_at: new Date(),
    };

    // 调度档位：管理接口 / 注册首次落档；backend_type / remote_providers 只由机器端注册写
    if (data.schedulingTier !== undefined) {
      updateData.scheduling_tier = data.schedulingTier;
    }
    if (data.backendType !== undefined) {
      updateData.backend_type = data.backendType;
    }
    if (data.remoteProvidersJson !== undefined) {
      updateData.remote_providers = data.remoteProvidersJson;
    }

    // 处理可选的 port 字段
    if (data.grpcPort !== undefined) {
      updateData.grpc_port = data.grpcPort;
    }
    if (data.proxyPort !== undefined) {
      updateData.proxy_port = data.proxyPort;
    }
    // 健康端口（截图回源用）：调用方自报了（非 undefined）才写；重新注册没自报不传这个键，不冲掉已有值
    if (data.healthPort !== undefined) {
      updateData.health_port = data.healthPort;
    }

    // 输出调试信息
    logger.info(`更新机器数据 (${id}):`, updateData);

    // 移除未定义的字段
    Object.keys(updateData).forEach((key) => {
      if (updateData[key] === undefined) {
        delete updateData[key];
      }
    });
    // 注意：机器状态更新不触碰会话。离线机器上的活跃会话由
    // machine-offline.service.ts 的 handleMachineOfflineSessions 统一结算，
    // 不能在这里按 machine_id 批量改写（会把早已结束的历史会话一并改掉）。
    await db('machines').where({ id }).update(updateData);
    return this.findById(id);
  }

  // 获取所有机器（分页）
  static async findAll(query: PaginationQuery = {}): Promise<PaginatedResponse<MachineInfo>> {
    try {
      logger.info('开始查询机器数据');
      const page = parseInt(query.page || '1', 10);
      const limit = parseInt(query.limit || '10', 10);
      const offset = (page - 1) * limit;
      const MACHINE_SORT_COLUMNS = [
        'id',
        'hostname',
        'ip',
        'status',
        'last_seen',
        'instance_count',
        'max_instances',
        'created_at',
        'updated_at',
      ];
      const ALLOWED_ORDER = ['asc', 'desc'];
      const sort = query.sort && MACHINE_SORT_COLUMNS.includes(query.sort) ? query.sort : 'last_seen';
      const order =
        query.order && ALLOWED_ORDER.includes(query.order.toLowerCase())
          ? (query.order.toLowerCase() as 'asc' | 'desc')
          : 'desc';

      const [machines, total] = await Promise.all([
        db('machines').orderBy(sort, order).limit(limit).offset(offset),
        db('machines').count('id as count').first(),
      ]);

      logger.info(`找到 ${machines.length} 台机器，总数 ${total ? total.count : 0}`);

      return {
        items: machines.map(mapMachineRow),
        total: total ? Number(total.count) : 0,
        page,
        limit,
        totalPages: Math.ceil((total ? Number(total.count) : 0) / limit),
      };
    } catch (error: unknown) {
      logger.error('查询机器数据失败:', error);
      throw error;
    }
  }

  // 指标超过这个时长没有更新，视为未知（心跳 30s 一次，允许连续丢 2 次）
  static readonly MAX_METRIC_AGE_MS = 90000;

  // 获取可用机器（实例数量最少的；CPU / 内存过载的机器优先避开；全部熔断时抛 AllMachinesTrippedError；
  // 候选全部过载时抛 AllMachinesOverloadedError，除非 rejectWhenOverloaded 为 false。
  // preferMachineId（会话亲和，feat/session-affinity）：该机器通过全部过滤后在候选里优先选它；
  // 不在候选里（离线 / 满 / 熔断 / 过载）就回退为按负载分配，亲和绝不绕过保护。
  // backend / tiers（云端浏览器池化调度）：backend 限定机器类型（默认 local，不显式允许就不会选到云端机器），
  // tiers 限定调度档位（默认三档全含）；限定后按档位从低到高选：有未过载候选时只在「未过载候选里最低的那一档」
  // 里选，这一档全过载而更高一档有空位就用更高一档；所有档都过载时沿用单档时代的行为（拒绝清单 / 回退
  // 只看最低一档）。所有机器都是主力且 backend 不过滤掉任何机器时，选择结果与改动前完全一致）
  static async findAvailable(
    options: {
      cpuThreshold?: number;
      memoryThreshold?: number;
      now?: number;
      maxMetricAgeMs?: number;
      /** 候选全部过载时是否拒绝；默认取 env.MACHINE_REJECT_WHEN_OVERLOADED */
      rejectWhenOverloaded?: boolean;
      /** 会话亲和的偏好机器 id：登录态在本地盘的会话优先回到那台（见 session-affinity.service.ts） */
      preferMachineId?: string;
      /** 机器类型：local 只选本地（默认）/ remote 只选云端 / any 都可以 */
      backend?: MachineInfo['backendType'] | 'any';
      /** 调度档位白名单：默认三档全含 */
      tiers?: SchedulingTier[];
    } = {}
  ): Promise<MachineInfo | null> {
    try {
      logger.info('开始查找可用机器');

      const cpuThreshold = options.cpuThreshold ?? env.MACHINE_CPU_OVERLOAD_THRESHOLD;
      const memoryThreshold = options.memoryThreshold ?? env.MACHINE_MEMORY_OVERLOAD_THRESHOLD;
      const rejectWhenOverloaded = options.rejectWhenOverloaded ?? env.MACHINE_REJECT_WHEN_OVERLOADED === 'true';
      const now = options.now ?? Date.now();
      const maxMetricAgeMs = options.maxMetricAgeMs ?? MachineModel.MAX_METRIC_AGE_MS;
      const backend = options.backend ?? 'local';
      const tiers = options.tiers ?? [...TIER_ORDER];

      // 直接从 connectionManager 获取已连接的机器
      const { connectionManager } = await import('../services/machine-grpc/index.js');
      const connectedMachineIds = connectionManager.getAllConnectedMachines();

      logger.info(`当前有 ${connectedMachineIds.length} 台已连接的机器`);

      if (connectedMachineIds.length === 0) {
        logger.info('没有已连接的机器');
        return null;
      }

      // 从数据库中获取这些已连接机器的详细信息（按 id 作为次序键，平票时结果稳定）。
      // backend / tiers 是「谁有资格」的过滤，排在容量条件之前，语义与原来的 whereRaw 一致
      let query = db('machines').whereIn('id', connectedMachineIds);
      if (backend === 'local' || backend === 'remote') {
        query = query.where('backend_type', backend);
      }
      query = query.whereIn('scheduling_tier', tiers).whereRaw('instance_count < max_instances');
      let machines = await query.orderBy('instance_count', 'asc').orderBy('id', 'asc');

      // 云端预算护栏（PR-2b）：在 SQL 之后、熔断过滤之前，把「所有 provider 的 kind 当日用量都到预算」
      // 的云端网关当作已满剔除。本地机器与 backend=local（默认）的调用完全不受影响
      if (backend !== 'local' && machines.some((machine) => machine.backend_type === 'remote')) {
        const { exhaustedKinds } = await import('../services/cloud-budget.service.js');
        const exhausted = await exhaustedKinds(new Date(now));
        if (exhausted.size > 0) {
          const budgetSkipped: string[] = [];
          machines = machines.filter((machine) => {
            if (machine.backend_type !== 'remote') {
              return true;
            }
            const providers = parseRemoteProviders(machine.remote_providers) ?? [];
            // provider 列表拿不到（旧注册 / 空）时不拦：选哪个 provider 本来就是机器端的事
            if (providers.length === 0) {
              return true;
            }
            if (providers.every((provider) => exhausted.has(provider.kind))) {
              budgetSkipped.push(`${machine.id} (${providers.map((provider) => provider.kind).join(',')})`);
              return false;
            }
            return true;
          });
          if (budgetSkipped.length > 0) {
            logger.warn(
              `因云端预算用完跳过 ${budgetSkipped.length} 台网关: ${budgetSkipped.join(', ')}（当日用量已达 daily_budget_seconds）`
            );
          }
          if (machines.length === 0) {
            logger.info('没有可用的已连接机器（云端网关的预算都用完）');
            return null;
          }
        }
      }

      logger.info(`找到 ${machines.length} 台可用的已连接机器`);

      if (machines.length === 0) {
        logger.info('没有可用的已连接机器（所有机器实例数已满）');
        return null;
      }

      // 按启动结果熔断过滤：处于冷却中的机器先剔除；剔除后一台不剩就直接拒绝本次分配
      //（负载过滤可以回退，熔断不行，原因见 AllMachinesTrippedError）
      const trippedIds = machineBreaker.getTrippedMachineIds(now);
      let healthy = machines;
      if (trippedIds.length > 0) {
        const skipped = machines.filter((machine) => trippedIds.includes(machine.id));
        if (skipped.length > 0) {
          for (const machine of skipped) {
            logger.warn(`因启动失败熔断跳过机器 ${machine.id}（冷却中，暂停分配新会话）`);
          }
          healthy = machines.filter((machine) => !trippedIds.includes(machine.id));
          if (healthy.length === 0) {
            // 可重试时间取候选机器里最早恢复的那台
            const retryAfterMs = Math.min(
              ...skipped.map((machine) => machineBreaker.getCooldownRemainingMs(machine.id, now))
            );
            logger.warn(
              `所有 ${machines.length} 台有容量的机器都在熔断冷却中，拒绝本次分配（约 ${Math.ceil(retryAfterMs / 1000)} 秒后有机器恢复）`
            );
            throw new AllMachinesTrippedError(retryAfterMs);
          }
        }
      }

      // 宿主机全局 CPU 只用来降权（issue #119）：实例数相同时宿主机 CPU 低的先选，未知的（旧机器端不报）按 0 不降权。
      // Array.prototype.sort 是稳定的，上面 SQL 的 id 次序保留作最后的兜底，结果确定
      const hostCpuOf = await this.getHostCpuUsageLookup();
      healthy = [...healthy].sort(
        (a, b) => a.instance_count - b.instance_count || (hostCpuOf(a.id) ?? 0) - (hostCpuOf(b.id) ?? 0)
      );

      // 按负载过滤：指标过期的机器按未知处理，不算过载
      const overloaded: Array<{ id: string; reason: string }> = [];
      const overloadedIds = new Set<string>();
      const candidates = healthy.filter((machine) => {
        const reason = this.describeOverload(machine, { cpuThreshold, memoryThreshold, now, maxMetricAgeMs });
        if (reason) {
          overloaded.push({ id: machine.id, reason });
          overloadedIds.add(machine.id);
          return false;
        }
        return true;
      });

      if (overloaded.length > 0) {
        logger.info(
          `因负载过高跳过 ${overloaded.length} 台机器: ${overloaded.map((item) => `${item.id} (${item.reason})`).join(', ')}`
        );
      }

      // 档位选择（设计 §3.2 第 3 条）：有未过载候选时只在「未过载候选里最低的那一档」里选；
      // 只有当所有候选档都全过载时才走下面的拒绝 / 回退，且只看最低一档
      let selectedPool: MachineRow[];
      if (candidates.length === 0) {
        // 最低一档 = 本次候选里（tiers 过滤后）档位最低、确实有机器的那一档
        const lowestTier = TIER_ORDER.find((tier) => healthy.some((machine) => machine.scheduling_tier === tier));
        const lowestOverloaded = lowestTier
          ? overloaded.filter((item) => this.tierOfMachine(healthy, item.id) === lowestTier)
          : overloaded;

        if (rejectWhenOverloaded) {
          const reasonList = lowestOverloaded.map((item) => `${item.id} (${item.reason})`).join(', ');
          logger.warn(
            `所有 ${healthy.length} 台有容量的机器 CPU 或内存都超过阈值 (cpu>${cpuThreshold}%, memory>${memoryThreshold}%)，拒绝本次分配: ${reasonList}`
          );
          recordOverloadOutcome(
            lowestOverloaded.map((item) => item.id),
            'reject'
          );
          throw new AllMachinesOverloadedError(
            lowestOverloaded.map((item) => item.id),
            Object.fromEntries(lowestOverloaded.map((item) => [item.id, item.reason]))
          );
        }
        // 开关关闭：不因为负载保护而拒绝服务，最低一档的过载机器回退为按实例数分配
        logger.warn(
          `所有 ${healthy.length} 台有容量的机器 CPU 或内存都超过阈值 (cpu>${cpuThreshold}%, memory>${memoryThreshold}%)，回退为按实例数分配`
        );
        if (lowestTier) {
          candidates.push(...healthy.filter((machine) => machine.scheduling_tier === lowestTier));
        }
        recordOverloadOutcome(
          lowestOverloaded.map((item) => item.id),
          'fallback'
        );
        selectedPool = candidates;
      } else {
        // 从低到高找第一个有未过载机器的档：低档全过载、高档有空位时自然落到高档（扩容 / 兜底的用途）。
        // candidates 非空时必有一档命中
        selectedPool = [];
        for (const tier of TIER_ORDER) {
          const tierCandidates = candidates.filter((machine) => machine.scheduling_tier === tier);
          if (tierCandidates.length > 0) {
            selectedPool = tierCandidates;
            break;
          }
        }
        logger.info(`按调度档位从 ${selectedPool[0].scheduling_tier} 档选择（候选 ${selectedPool.length} 台）`);
      }

      // 会话亲和：先在「选定档的未过载候选」里认领偏好机器。
      // 偏好机器在更高一档时不认领（档位决定「谁有资格」，亲和只决定「有资格的里面选谁」）；
      // rejectWhenOverloaded=false 时兜底塞回的过载机器也不认——必须在过载兜底之前从未过载候选里认领，
      // 否则偏好机器哪怕过载、哪怕实例数最多也会被选中（与「目标机器不可用就回退按负载分配」不一致）
      const preferredCandidate = options.preferMachineId
        ? selectedPool.find((candidate) => candidate.id === options.preferMachineId && !overloadedIds.has(candidate.id))
        : undefined;

      // 会话亲和：偏好机器通过了全部过滤（在线 / 并发槽 / 熔断 / 过载 / 档位，见上面的认领）就
      // 直接选它，不看实例数 / 宿主机 CPU 排序——登录态在本地盘的会话优先回到那台机器；
      // 选定档的未过载候选里没有它（离线 / 满 / 熔断 / 过载 / 在更高一档）就回退为按负载分配，亲和绝不绕过保护
      if (options.preferMachineId) {
        if (preferredCandidate) {
          logger.info(
            `会话亲和: 目标机器 ${preferredCandidate.id} 可用，优先分配 (${preferredCandidate.instance_count}/${preferredCandidate.max_instances})`
          );
          return mapMachineRow(preferredCandidate);
        }
        logger.info(`会话亲和: 目标机器 ${options.preferMachineId} 不在选定档的未过载候选里，回退为按负载分配`);
      }

      const machine = selectedPool[0];
      const hostCpu = hostCpuOf(machine.id);
      logger.info(
        `选择机器: ${machine.id}, 当前实例数: ${machine.instance_count}/${machine.max_instances}` +
          `${hostCpu === undefined ? '' : `, 宿主机 CPU ${hostCpu}%`}`
      );

      return mapMachineRow(machine);
    } catch (error: unknown) {
      // 全部熔断 / 全部过载是有意的拒绝，要把原因带给调用方，不能和"查找出错"一样吞成 null
      if (error instanceof AllMachinesTrippedError || error instanceof AllMachinesOverloadedError) {
        throw error;
      }
      logger.error('查找可用机器失败:', error);
      return null;
    }
  }

  /** 机器 id → 调度档位（只在 healthy 候选里查，查不到返回 undefined） */
  private static tierOfMachine(healthy: MachineRow[], machineId: string): SchedulingTier | undefined {
    return healthy.find((machine) => machine.id === machineId)?.scheduling_tier as SchedulingTier | undefined;
  }

  /**
   * 已连接、且并发槽已满（instance_count >= max_instances）的机器 id，按 id 排序。
   * 给「并发槽全满时找机器回收空闲会话」用：只收已连接的，没连接的发了回收请求也没人处理。
   */
  static async findFullMachineIds(): Promise<string[]> {
    const { connectionManager } = await import('../services/machine-grpc/index.js');
    const connectedMachineIds = connectionManager.getAllConnectedMachines();
    if (connectedMachineIds.length === 0) {
      return [];
    }

    const machines = await db('machines')
      .whereIn('id', connectedMachineIds)
      .whereRaw('instance_count >= max_instances')
      .orderBy('id', 'asc')
      .select('id');
    return machines.map((machine) => machine.id);
  }

  /**
   * 取「机器 id → 宿主机全局 CPU」的查表函数。宿主机 CPU 只在内存态（心跳写入），不查库、不落表；
   * 内存态取不到时返回「全部未知」，不影响分配
   */
  private static async getHostCpuUsageLookup(): Promise<(machineId: string) => number | undefined> {
    try {
      const { memoryStore } = await import('../services/memory-store.service.js');
      return (machineId: string) => memoryStore.getMachine(machineId)?.host_cpu_usage;
    } catch (error: unknown) {
      logger.warn('读取机器的宿主机 CPU 失败，按未知处理:', error);
      return () => undefined;
    }
  }

  // 判断机器是否过载，返回过载原因（未过载或指标未知时返回空字符串）
  // machine 参数只用于取 id；指标的新鲜度来自心跳追踪器
  private static describeOverload(
    machine: MachineRow,
    thresholds: { cpuThreshold: number; memoryThreshold: number; now: number; maxMetricAgeMs: number }
  ): string {
    // 新鲜度看管理端最后一次收到心跳的时刻，不解析数据库里的 last_seen
    // （dateStrings 返回不带时区的字符串，按进程本地时区解析会出错）
    const lastHeartbeatAt = getLastHeartbeatAt(machine.id);
    // 拿不到心跳记录（刚重连还没心跳）按未知处理，不算过载
    if (lastHeartbeatAt === undefined || thresholds.now - lastHeartbeatAt > thresholds.maxMetricAgeMs) {
      return '';
    }

    return describeMetricOverload(machine.cpu_usage, machine.memory_usage, thresholds);
  }

  // 增加实例计数
  static async incrementInstanceCount(id: string): Promise<void> {
    await db('machines').where({ id }).increment('instance_count', 1);
  }

  /**
   * 每条心跳按 max(库里活跃会话数, 机器上报的存活浏览器数) 校正 instance_count（issue #76）。
   * 以前心跳直接拿 active_sessions 无条件覆盖，这里换成取较大值，因为：
   * - 刚创建、浏览器还在启动的会话：库里已是 created，机器列表里还没有。无条件覆盖会把这份预留抹掉，
   *   容量判断 instance_count < max_instances 被超发
   * - 库里有活跃行但机器没上报的（启动中、或机器已关但状态更新还在路上）也要算数
   * - dbActive：created / connected 的会话行（行从创建就存在，包含正在启动的）
   * - reported：机器上真实存活的浏览器数（包含库里已结算但浏览器还活着的）
   * 防并发丢更新：往上调只升不降（instance_count < corrected）；往下调用 CAS（等于这次读到的值才写），
   * 期间被创建 / 结算改过就留给下条心跳。返回是否真的写了。
   */
  static async syncInstanceCount(id: string, reportedActiveSessions: number): Promise<boolean> {
    const reported =
      Number.isFinite(reportedActiveSessions) && reportedActiveSessions > 0 ? Math.floor(reportedActiveSessions) : 0;

    const machine = await db('machines').where({ id }).select('instance_count').first();
    if (!machine) {
      return false;
    }
    const current = Number(machine.instance_count);

    const active = await db('sessions')
      .where({ machine_id: id })
      .whereIn('status', ['created', 'connected'])
      .count('id as count')
      .first();
    const dbActive = active ? Number(active.count) : 0;
    if (!Number.isFinite(dbActive)) {
      return false;
    }

    const corrected = Math.max(dbActive, reported);
    if (corrected === current) {
      return false;
    }

    // 只在条件成立时写；写入 0 行说明期间被创建 / 结算路径改过，留给下条心跳
    const updatedAt = new Date();
    const query =
      corrected > current
        ? db('machines').where({ id }).where('instance_count', '<', corrected)
        : db('machines').where({ id }).where('instance_count', current);
    const affected = await query.update({ instance_count: corrected, updated_at: updatedAt });
    if (Number(affected) <= 0) {
      return false;
    }

    logger.info(
      `机器 ${id} 实例数按心跳校正: ${current} → ${corrected} (库内活跃会话 ${dbActive}, 机器上报 ${reported})`
    );
    return true;
  }

  static async decrementInstanceCount(id: string): Promise<void> {
    await db('machines')
      .where({ id })
      .update({
        instance_count: db.raw('CASE WHEN instance_count > 0 THEN instance_count - 1 ELSE 0 END'),
        updated_at: new Date(),
      });
  }

  // 标记机器离线
  static async markOffline(id: string): Promise<void> {
    await db('machines').where({ id }).update({
      status: 'offline',
      updated_at: new Date(),
    });
  }

  // 检查并标记超时的机器为离线
  static async checkOfflineMachines(timeoutMinutes: number = 5): Promise<number> {
    const cutoffDate = new Date(Date.now() - timeoutMinutes * 60 * 1000);
    const result = await db('machines').where('status', 'online').where('last_seen', '<', cutoffDate).update({
      status: 'offline',
      updated_at: new Date(),
    });

    return result;
  }

  // 根据状态查找机器
  static async findByStatus(status: string): Promise<PaginatedResponse<MachineInfo>> {
    try {
      const machines = await db('machines').where({ status });

      return {
        items: machines.map(mapMachineRow),
        total: machines.length,
        page: 1,
        limit: machines.length,
        totalPages: 1,
      };
    } catch (error: unknown) {
      logger.error(`查询${status}状态的机器失败:`, error);
      return {
        items: [],
        total: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
      };
    }
  }

  // 删除长时间未活动的离线机器
  static async deleteOldMachines(cutoffDate: Date): Promise<number> {
    try {
      // 只删除离线状态的机器
      const result = await db('machines').where('status', 'offline').where('last_seen', '<', cutoffDate).delete();

      return result;
    } catch (error: unknown) {
      logger.error('删除旧机器记录失败:', error);
      return 0;
    }
  }

  // 删除指定ID的机器
  static async delete(id: string): Promise<boolean> {
    try {
      // 删除机器记录
      const result = await db('machines').where({ id }).delete();

      return result > 0;
    } catch (error: unknown) {
      logger.error(`删除机器失败 (${id}):`, error);
      return false;
    }
  }

  // 统计所有机器数
  static async countAll(): Promise<number> {
    try {
      const result = await db('machines').count('id as count').first();
      return result ? Number(result.count) : 0;
    } catch (error: unknown) {
      logger.error('统计机器数失败:', error);
      return 0;
    }
  }

  // 统计在线机器数
  static async countOnline(): Promise<number> {
    try {
      const result = await db('machines').where('status', 'online').count('id as count').first();
      return result ? Number(result.count) : 0;
    } catch (error: unknown) {
      logger.error('统计在线机器数失败:', error);
      return 0;
    }
  }

  // 获取所有机器（不分页）
  static async getAll(): Promise<MachineInfo[]> {
    try {
      const machines = await db('machines').orderBy('last_seen', 'desc');

      return machines.map(mapMachineRow);
    } catch (error: unknown) {
      logger.error('获取所有机器失败:', error);
      return [];
    }
  }

  /**
   * 管理后台「进行中」会话的状态口径：created + connected（与界面上「进行中」一致）。
   * 详情的 COUNT 和列表的分组 COUNT 都用它，保证列表与详情数值对得上。
   */
  static readonly ACTIVE_SESSION_STATUSES: SessionStatus[] = [SessionStatus.CREATED, SessionStatus.CONNECTED];

  /**
   * 由库里的状态推导管理后台展示的机器状态：offline → offline；在线且实例满 → busy；其余 online。
   * 库里历史遗留的 busy（旧的 /api/machines/:id/status 写入的）按「在线」处理再推导。
   * 只在读取时推导，不改机器端上报、也不回写库。
   */
  static deriveListStatus(
    dbStatus: string,
    instanceCount: number,
    maxInstances: number
  ): 'online' | 'offline' | 'busy' {
    if (dbStatus === 'offline') return 'offline';
    return instanceCount >= maxInstances ? 'busy' : 'online';
  }

  /**
   * healthStatus 口径（详情与列表同一份）：不在线 → offline；在线且「实例使用率 ≥ 90%，或 CPU > 80，或内存 > 80」→ warning；否则 healthy。
   */
  static deriveHealthStatus(machine: {
    status: string;
    instanceCount: number;
    maxInstances: number;
    cpuUsage?: number;
    memoryUsage?: number;
  }): 'healthy' | 'warning' | 'offline' | 'unknown' {
    if (machine.status === 'online') {
      const usageRatio = machine.instanceCount / machine.maxInstances;
      if (usageRatio >= 0.9) {
        return 'warning';
      }
      if (machine.cpuUsage && machine.cpuUsage > 80) {
        return 'warning';
      }
      if (machine.memoryUsage && machine.memoryUsage > 80) {
        return 'warning';
      }
      return 'healthy';
    }
    return 'offline';
  }

  /**
   * 新后台机器列表：按 hostname 升序，活跃会话数用一条按 machine_id 分组的 COUNT 一次取齐（不逐台查）。
   * status 筛选作用于推导后的状态，search 匹配主机名 / IP（不区分大小写，看列的 collation / SQLite 默认行为）。
   */
  static async getAdminList(
    filters: { status?: 'online' | 'offline' | 'busy'; search?: string } = {}
  ): Promise<AdminMachineListItem[]> {
    try {
      let query = db('machines').orderBy('hostname', 'asc');
      if (filters.search) {
        const keyword = `%${filters.search}%`;
        query = query.where((builder) => {
          builder.where('hostname', 'like', keyword).orWhere('ip', 'like', keyword);
        });
      }
      const machines = await query;

      const activeCounts = new Map<string, number>();
      if (machines.length > 0) {
        const rows = await db('sessions')
          .select('machine_id')
          .whereIn(
            'machine_id',
            machines.map((machine) => machine.id)
          )
          .whereIn('status', MachineModel.ACTIVE_SESSION_STATUSES)
          .count('id as count')
          .groupBy('machine_id');
        for (const row of rows) {
          activeCounts.set(String(row.machine_id), Number(row.count));
        }
      }

      const items = machines.map((row) => {
        const info = mapMachineRow(row);
        return {
          ...info,
          // 响应 schema 里这两个端口声明为可空：未配置时补成 null，保证键一定出现
          grpcPort: info.grpcPort ?? null,
          proxyPort: info.proxyPort ?? null,
          status: MachineModel.deriveListStatus(row.status, row.instance_count, row.max_instances),
          activeSessions: activeCounts.get(row.id) ?? 0,
          healthStatus: MachineModel.deriveHealthStatus(info),
        };
      });

      return filters.status ? items.filter((item) => item.status === filters.status) : items;
    } catch (error: unknown) {
      logger.error('查询管理后台机器列表失败:', error);
      return [];
    }
  }

  // 获取机器详情（包含活跃会话数）。取数口径与新列表接口共用上面的常量和纯函数，两边数值保持一致
  static async getDetailById(id: string): Promise<
    | (MachineInfo & {
        activeSessions: number;
        healthStatus: 'healthy' | 'warning' | 'offline' | 'unknown';
      })
    | null
  > {
    try {
      const machine = await this.findById(id);
      if (!machine) return null;

      // 获取活跃会话数（created + connected 都算进行中）
      const activeSessionsResult = await db('sessions')
        .where({ machine_id: id })
        .whereIn('status', MachineModel.ACTIVE_SESSION_STATUSES)
        .count('id as count')
        .first();
      const machineActiveSessions = activeSessionsResult ? Number(activeSessionsResult.count) : 0;

      return {
        ...machine,
        activeSessions: machineActiveSessions,
        healthStatus: MachineModel.deriveHealthStatus(machine),
      };
    } catch (error: unknown) {
      logger.error('获取机器详情失败:', error);
      return null;
    }
  }

  // 执行健康检查
  static async healthCheck(id: string): Promise<{
    machineId: string;
    status: 'healthy' | 'unhealthy';
    grpcConnected: boolean;
    responseTime?: number;
    activeInstances?: number;
    systemInfo?: {
      cpuUsage: number;
      memoryUsage: number;
      diskUsage: number;
      uptime?: number;
    };
    error?: string;
    checkedAt: Date;
  }> {
    try {
      const machine = await this.findById(id);
      if (!machine) {
        return {
          machineId: id,
          status: 'unhealthy',
          grpcConnected: false,
          error: '机器不存在',
          checkedAt: new Date(),
        };
      }

      // 导入 gRPC 连接管理器
      const { connectionManager } = await import('../services/machine-grpc/index.js');

      const startTime = Date.now();
      try {
        // 检查机器是否连接
        const isConnected = connectionManager.isConnected(id);

        if (!isConnected) {
          return {
            machineId: id,
            status: 'unhealthy',
            grpcConnected: false,
            error: '机器未连接',
            responseTime: Date.now() - startTime,
            checkedAt: new Date(),
          };
        }

        // 尝试获取机器状态
        const machineStatus = await connectionManager.getMachineStatus(id);
        const responseTime = Date.now() - startTime;

        return {
          machineId: id,
          status: 'healthy',
          grpcConnected: true,
          responseTime,
          activeInstances: machineStatus.active_sessions || machine.instanceCount,
          systemInfo: {
            cpuUsage: machineStatus.cpu_usage || machine.cpuUsage || 0,
            memoryUsage: machineStatus.memory_usage || machine.memoryUsage || 0,
            diskUsage: machineStatus.disk_space || machine.diskUsage || 0,
          },
          checkedAt: new Date(),
        };
      } catch (grpcError: unknown) {
        return {
          machineId: id,
          status: 'unhealthy',
          grpcConnected: false,
          error: (grpcError as Error).message || 'gRPC 连接失败',
          checkedAt: new Date(),
        };
      }
    } catch (error: unknown) {
      logger.error('健康检查失败:', error);
      return {
        machineId: id,
        status: 'unhealthy',
        grpcConnected: false,
        error: (error as Error).message || '健康检查失败',
        checkedAt: new Date(),
      };
    }
  }

  // 批量健康检查
  static async batchHealthCheck(ids: string[]): Promise<
    Array<{
      machineId: string;
      status: 'healthy' | 'unhealthy';
      error?: string;
    }>
  > {
    const results = await Promise.all(
      ids.map(async (id) => {
        const result = await this.healthCheck(id);
        return {
          machineId: id,
          status: result.status,
          error: result.error,
        };
      })
    );

    return results;
  }
}

export default MachineModel;
