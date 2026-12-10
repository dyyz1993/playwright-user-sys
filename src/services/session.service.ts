import { SessionModel } from '../models/session/index.js';
// 两个容量错误要 instanceof 判断，必须是值导入（type-only 导入运行时是 undefined）
import { MachineModel, AllMachinesOverloadedError, AllMachinesTrippedError } from '../models/machine.model.js';
import { SessionStatus, SessionCreateOptions, WebhookEventType } from '@shared/types/index.js';
import type { CloudPlacement, MachineInfo, SchedulingTier } from '@shared/types/index.js';
import { logger } from '@shared/utils/logger.js';
import { createWebhookEvent } from '../utils/webhook.js';
import { NotFoundError } from '../utils/errors.js';
import { env } from '../config/env.js';
import { db } from '../config/database.js';
import { summarizeSessionOptions } from '../utils/session-options-summary.js';
import { calculateCreditsUsed } from '@shared/utils/credits-calculator.js';
import { v4 as uuidv4 } from 'uuid';
import { machineBreaker } from './machine-circuit-breaker.service.js';
import { findLoginStateHomeMachineId, needsLoginStateAffinity } from './session-affinity.service.js';
import { resolveCloudPlacement, appendCloudHintIfUseful } from './cloud-placement.js';
import { recordCloudUsageStart, settleCloudUsage } from './cloud-usage-ledger.service.js';
// Dynamic import to avoid import-time side effects (gRPC/proto loading)
// machine-grpc/index.ts creates connectionManager and loads proto at import time

export interface ReleaseSessionOptions {
  sessionId: string;
  userId: number;
  machineId?: string;
  force?: boolean;
}

export interface ReleaseSessionResult {
  sessionId: string;
  duration: number;
  creditsUsed: number;
  alreadyDisconnected: boolean;
}

const TERMINAL_STATUSES: SessionStatus[] = [
  SessionStatus.DISCONNECTED,
  SessionStatus.ERROR,
  SessionStatus.EXPIRED,
  SessionStatus.COMPLETED,
];

/**
 * 没有任何机器能接新会话（没有已连接的机器，或并发槽全部已满且回收不到空闲会话）。
 * 是暂时不可用而不是服务器出错：调用方回 503 + Retry-After，由 SDK 重试。
 */
export class NoCapacityError extends Error {
  /** 建议调用方多久后重试（毫秒） */
  readonly retryAfterMs = 30000;

  /** 没有已连接的机器和并发槽全满是两种情况，文案要能区分，排障时一眼看出是哪一种 */
  constructor(message: string = '所有机器并发已满，请稍后再试') {
    super(message);
    this.name = 'NoCapacityError';
  }
}

/**
 * 选一台能接新会话的机器（issue #100 + 云端浏览器池化调度）：
 * 1. 第一趟在「主力 + 扩容」里找（backend 按放置意图限定：local / any / remote），拿到就用；
 *    这一趟「主力 + 扩容全部熔断 / 全部过载」抛出的 AllMachinesTrippedError / AllMachinesOverloadedError
 *    先记下来继续走兜底趟（设计 §3.2：兜底档 = 「主力和扩容都不行（含回收空闲之后）才用」，全部熔断
 *    也是「都不行」——本地机器全都启动失败恰恰是最需要云端兜底的场景）
 * 2. 没有已连接机器或全部满员 → 提前回收开着时，先在满员的机器上回收 1 个空闲会话再选一次（仍在主力 + 扩容）
 * 3. 还是没有 → 第二趟在「兜底」档里找；拿到机器就用（日志注明进兜底的原因），兜底趟自己也抛错则抛第一趟的错误
 * 4. 兜底也没有 → 第一趟记过错误就原样抛（保持 503 + Retry-After 语义）；否则 NoCapacityError，
 *    没开云端的账号在存在云端机器时补一句提示
 *
 * 会话亲和（feat/session-affinity）：登录态只存在于一台机器本地盘的会话
 * （sharedUserData / storageStatePath，见 session-affinity.service.ts），把推断出的目标机器
 * 作为 preferMachineId 传给 findAvailable——它通过了全部保护（在线 / 并发槽 / 熔断 / 过载 / 档位）
 * 就优先选它，不可用就回退按负载分配。开关 SESSION_AFFINITY（默认开）；推断失败也绝不挡建会话。
 */
async function pickMachineForNewSession(
  userId: number,
  options: SessionCreateOptions,
  placement: CloudPlacement,
  allowCloud: boolean
): Promise<Pick<MachineInfo, 'id' | 'ip' | 'proxyPort' | 'backendType' | 'schedulingTier' | 'remoteProviders'>> {
  let preferMachineId: string | undefined;
  if (env.SESSION_AFFINITY !== 'false' && needsLoginStateAffinity(options)) {
    try {
      preferMachineId = (await findLoginStateHomeMachineId(userId, options)) ?? undefined;
      if (preferMachineId) {
        logger.info(`会话亲和: 用户 ${userId} 的登录态在机器 ${preferMachineId}，优先尝试`);
      }
    } catch (error: unknown) {
      logger.warn('会话亲和: 推断登录态所在机器失败，按无亲和继续:', error);
      preferMachineId = undefined;
    }
  }

  const backend: MachineInfo['backendType'] | 'any' =
    placement === 'local' ? 'local' : placement === 'remote' ? 'remote' : 'any';
  const firstPassTiers: SchedulingTier[] = ['primary', 'overflow'];

  // 第一趟：主力 + 扩容。全部熔断 / 全部过载的错误记住并继续兜底趟；其它错误（查找出错等）照常上抛
  let firstPassError: AllMachinesTrippedError | AllMachinesOverloadedError | undefined;
  const tryFindInFirstPass = async (): Promise<MachineInfo | null> => {
    try {
      return await MachineModel.findAvailable({ preferMachineId, backend, tiers: firstPassTiers });
    } catch (error: unknown) {
      if (error instanceof AllMachinesTrippedError || error instanceof AllMachinesOverloadedError) {
        logger.warn(`主力 + 扩容档全部熔断 / 过载（${error.name}），记住该错误并继续尝试兜底档: ${error.message}`);
        firstPassError = error;
        return null;
      }
      throw error;
    }
  };

  const machine = await tryFindInFirstPass();
  if (machine) {
    return machine;
  }

  // 第一趟没抛错才做回收：全部熔断时回收了也选不回来（findAvailable 还是抛同一个错），直接走兜底趟
  if (!firstPassError && env.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE !== 'false') {
    // 回收只是尽力腾位置：出错按回收不到处理，最终由 NoCapacityError 统一表达
    let reclaimed: string[] = [];
    try {
      const { reclaimIdleSessionForCapacity } = await import('./session-reclaim.service.js');
      reclaimed = await reclaimIdleSessionForCapacity();
    } catch (error: unknown) {
      logger.error('并发槽已满时回收空闲会话失败:', error);
    }

    if (reclaimed.length > 0) {
      // 回收后第二次选择仍可能抛过载 / 熔断错误，同样记住并继续兜底趟
      const machine = await tryFindInFirstPass();
      if (machine) {
        return machine;
      }
    }
  }

  // 第二趟：兜底档。第一趟（主力 + 扩容，含回收）返回空才会走到这里
  try {
    const fallbackMachine = await MachineModel.findAvailable({ preferMachineId, backend, tiers: ['fallback'] });
    if (fallbackMachine) {
      logger.info(
        firstPassError
          ? `主力与扩容档全部熔断 / 过载（${firstPassError.name}），会话落到兜底档机器 ${fallbackMachine.id}`
          : `主力与扩容档无容量，会话落到兜底档机器 ${fallbackMachine.id}`
      );
      return fallbackMachine;
    }
  } catch (fallbackError: unknown) {
    // 兜底档自己也全熔断 / 全过载：抛第一趟记住的错误（更早、更根本的原因，Retry-After 语义不变）
    if (firstPassError) {
      logger.warn(`兜底档也无机器可用，抛出主力 + 扩容档的错误: ${firstPassError.message}`);
      throw firstPassError;
    }
    throw fallbackError;
  }

  // 兜底趟没拿到机器（没有兜底机器，或都满了）：抛第一趟记住的错误，不要换成 NoCapacity
  // （调用方照旧拿到 503 + Retry-After 语义）
  if (firstPassError) {
    logger.warn(`兜底档无机器可用，抛出主力 + 扩容档的错误: ${firstPassError.message}`);
    throw firstPassError;
  }

  // 一台机器都没连上时说「并发已满」会误导排障，区分开
  const { connectionManager } = await import('./machine-grpc/index.js');
  if (connectionManager.getAllConnectedMachines().length === 0) {
    logger.error('没有可用的实例机器（当前没有在线的机器）');
    throw new NoCapacityError('当前没有在线的机器，请稍后再试');
  }

  if (placement === 'remote') {
    logger.error('没有可用的云端机器（云端网关并发槽已满）');
    throw new NoCapacityError('云端浏览器并发已满，请稍后再试');
  }

  // 评审 5：请求带了只有本地机器才支持的能力（代理 / 按站点代理分流 / 共享登录态 / 本地登录态文件）
  // → 放置意图必是 local，本地满而云端网关还有空位时，补一句说明为什么兜底用不上。
  // 文案不能带「该账号未开通云端浏览器」这个 403 触发短语；不带这些选项的请求文案一字不变
  const forcedLocalByOptions = Boolean(
    options.proxy || options.proxyBypass || options.sharedUserData || options.storageStatePath
  );
  let hasFreeRemoteCapacity = false;
  if (forcedLocalByOptions) {
    const freeRemoteRow = await db('machines')
      .whereIn('id', connectionManager.getAllConnectedMachines())
      .where('backend_type', 'remote')
      .whereRaw('instance_count < max_instances')
      .count('id as count')
      .first();
    hasFreeRemoteCapacity = freeRemoteRow ? Number(freeRemoteRow.count) > 0 : false;
    if (hasFreeRemoteCapacity) {
      logger.error('本地专属会话无容量（本地机器并发槽已满），而云端网关有空位但做不了这类会话');
      throw new NoCapacityError(
        '所有机器并发已满，请稍后再试（这个会话带了代理 / 共享登录态 / 本地登录态文件，只能使用本地机器，云端兜底用不上）'
      );
    }
  }

  // 没开云端的账号：本地机器无容量而云端网关还有富余时，补一句提示（确实存在云端机器才补，别误导）
  let hasRemoteMachine = false;
  if (!allowCloud && !forcedLocalByOptions) {
    const remoteRow = await db('machines')
      .whereIn('id', connectionManager.getAllConnectedMachines())
      .where('backend_type', 'remote')
      .count('id as count')
      .first();
    hasRemoteMachine = remoteRow ? Number(remoteRow.count) > 0 : false;
  }
  const baseMessage = '所有机器并发已满，请稍后再试';
  logger.error(
    `没有可用的实例机器（所有机器并发槽已满，且没有可回收的空闲会话）${hasRemoteMachine ? '；该账号未开通云端浏览器' : ''}`
  );
  throw new NoCapacityError(appendCloudHintIfUseful(baseMessage, hasRemoteMachine, allowCloud));
}

// 仅供单测验证两趟选机器与放置意图的组合（不在对外 API 表面上）
export { pickMachineForNewSession };

export async function releaseSession(options: ReleaseSessionOptions): Promise<ReleaseSessionResult> {
  const { sessionId, userId, machineId } = options;

  return db.transaction(async (trx) => {
    const session = await trx('sessions').where({ id: sessionId }).first();
    if (!session) {
      throw new NotFoundError('会话', sessionId);
    }

    if (TERMINAL_STATUSES.includes(session.status as SessionStatus)) {
      return {
        sessionId,
        duration: session.duration || 0,
        creditsUsed: session.credits_used || 0,
        alreadyDisconnected: true,
      };
    }

    const now = new Date();
    const startTime = session.start_time ? new Date(session.start_time) : new Date(session.created_at);
    const duration = Math.max(0, Math.floor((now.getTime() - startTime.getTime()) / 1000));

    const creditsUsed = calculateCreditsUsed(duration);
    const initialCreditsUsed = session.credits_used || 0;
    const creditsDiff = creditsUsed - initialCreditsUsed;

    const updateResult = await trx('sessions').where({ id: sessionId }).whereNotIn('status', TERMINAL_STATUSES).update({
      status: SessionStatus.DISCONNECTED,
      end_time: now,
      duration,
      credits_used: creditsUsed,
      updated_at: now,
    });

    if (updateResult === 0) {
      const current = await trx('sessions').where({ id: sessionId }).first();
      return {
        sessionId,
        duration: current?.duration || duration,
        creditsUsed: current?.credits_used || creditsUsed,
        alreadyDisconnected: true,
      };
    }

    if (creditsDiff !== 0) {
      if (creditsDiff > 0) {
        const absDiff = creditsDiff;
        const affected = await trx('users')
          .where({ id: userId })
          .where('credits', '>=', absDiff)
          .decrement('credits', absDiff);
        if (affected === 0) {
          await trx('users').where({ id: userId }).update({ credits: 0, updated_at: now });
        }
      } else {
        await trx('users').where({ id: userId }).increment('credits', -creditsDiff);
      }

      const userAfterSettlement = await trx('users').where({ id: userId }).first();
      if (!userAfterSettlement) {
        throw new NotFoundError('用户', String(userId));
      }
      const balanceAfter = userAfterSettlement.credits;

      await trx('credit_history').insert({
        user_id: userId,
        amount: Math.abs(creditsDiff),
        action: creditsDiff > 0 ? 'use' : 'refund',
        balance_after: balanceAfter,
        description: `Session settlement: ${sessionId.substring(0, 8)}... (${duration}s, pre-deducted: ${initialCreditsUsed}, actual: ${creditsUsed})`,
        metadata: JSON.stringify({
          session_id: sessionId,
          duration,
          pre_deducted: initialCreditsUsed,
          actual: creditsUsed,
          diff: creditsDiff,
        }),
        created_at: now,
        updated_at: now,
      });
    }

    if (machineId) {
      await trx('machines')
        .where({ id: machineId })
        .update({
          instance_count: trx.raw('CASE WHEN instance_count > 0 THEN instance_count - 1 ELSE 0 END'),
          updated_at: now,
        });
    }

    // 云端用量流水（PR-2b）：主动释放算一段墙钟，结束原因 released；在同一个事务里关记录，
    // 幂等（WHERE ended_at IS NULL），只对有流水的会话生效
    if (session.backend_type === 'remote') {
      await settleCloudUsage(sessionId, 'released', { trx, now });
    }

    return { sessionId, duration, creditsUsed, alreadyDisconnected: false };
  });
}

const SESSION_COST = 1;

/**
 * 创建会话失败时退回预扣的点数。
 * 调用方拿到的是错误、拿不到可用会话，这 1 点不能收。退款失败只记日志：
 * 不能让它盖掉原始的启动错误。
 */
async function refundPreDeductedCredits(sessionId: string, userId: number): Promise<void> {
  try {
    await db.transaction(async (trx) => {
      await trx('users').where({ id: userId }).increment('credits', SESSION_COST);
      await trx('sessions').where({ id: sessionId }).update({ credits_used: 0 });
      const userAfterRefund = await trx('users').where({ id: userId }).first();

      const now = new Date();
      await trx('credit_history').insert({
        user_id: userId,
        amount: SESSION_COST,
        action: 'refund',
        balance_after: userAfterRefund!.credits,
        description: `Session launch failed refund: ${sessionId.substring(0, 8)}...`,
        metadata: JSON.stringify({ type: 'launch_failed_refund', session_id: sessionId }),
        created_at: now,
        updated_at: now,
      });
    });
    logger.info(`已退回启动失败会话的预扣点数 (sessionId: ${sessionId}, ${SESSION_COST} 点)`);
  } catch (refundError: unknown) {
    logger.error(`退回预扣点数失败 (sessionId: ${sessionId}):`, refundError);
  }
}

/**
 * 创建浏览器会话的核心服务
 * 从controller抽离出来，供API和WebSocket直连两种方式共同使用
 * @param userId 用户ID
 * @param options 会话选项
 * @param isWebSocketDirect 是否为WebSocket直连模式，默认为false
 */
export async function createBrowserSession(
  userId: number,
  options: SessionCreateOptions = {},
  isWebSocketDirect = false,
  isDemo = false
) {
  if (!options.viewport) {
    options.viewport = {
      width: 1280,
      height: 800,
    };
  }

  // 选项摘要进日志：storageState 的 cookies、proxy 地址等敏感内容只打存在性 / 条数，不还原（见 session-options-summary.ts）
  logger.info(`创建会话的选项: ${summarizeSessionOptions(options)}`);

  // 账号的云端开关要在选机器之前读一次（放置意图依赖它；建会话事务里才读用户行就晚了——机器已经选好）
  const userForPlacement = await db('users').where({ id: userId }).first('allow_cloud');
  const allowCloud = Number(userForPlacement?.allow_cloud ?? 0) === 1;
  // 请求形态 + 账号开关 → 放置意图（local / any / remote）；cloud: true 而账号没开在这里就报错，
  // 不会走到选机器和预扣点数
  const placement = resolveCloudPlacement({ options, allowCloud, isDemo });

  logger.info('开始查找可用的实例机器');
  const machine = await pickMachineForNewSession(userId, options, placement, allowCloud);

  const machineId = machine.id;
  logger.info(`找到可用的实例机器: ${machineId}`);

  const { sessionId, createdAt } = await db.transaction(async (trx) => {
    const user = await trx('users').where({ id: userId }).first();
    if (!user) {
      throw new NotFoundError('用户', String(userId));
    }

    if (!isDemo) {
      if (user.credits <= 0) {
        throw new Error('点数不足，请联系管理员充值');
      }

      if (user.credits < SESSION_COST) {
        throw new Error('点数不足，无法创建会话');
      }
    }

    const activeResult = await trx('sessions')
      .where({ user_id: userId })
      .whereIn('status', [SessionStatus.CREATED, SessionStatus.CONNECTED])
      .count('id as count')
      .first();
    const activeCount = activeResult ? Number(activeResult.count) : 0;

    if (activeCount >= env.MAX_SESSIONS_PER_USER) {
      throw new Error(
        `Session limit reached: user has ${activeCount} active sessions, max is ${env.MAX_SESSIONS_PER_USER}`
      );
    }

    const [machineInTx] = await trx('machines')
      .where({ id: machineId })
      .whereRaw('instance_count < max_instances')
      .select('*')
      .forUpdate()
      .limit(1);
    if (!machineInTx) {
      throw new Error('Machine no longer available');
    }

    const now = new Date();
    if (!isDemo) {
      const affectedRows = await trx('users')
        .where({ id: userId })
        .where('credits', '>=', SESSION_COST)
        .decrement('credits', SESSION_COST);

      if (affectedRows === 0) {
        throw new Error('积分不足，无法创建会话');
      }

      const userAfterDeduction = await trx('users').where({ id: userId }).first();
      const balanceAfter = userAfterDeduction!.credits;

      await trx('credit_history').insert({
        user_id: userId,
        amount: SESSION_COST,
        action: 'use',
        balance_after: balanceAfter,
        description: `Session pre-deduct: user ${userId}`,
        metadata: JSON.stringify({ type: 'pre_deduct' }),
        created_at: now,
        updated_at: now,
      });
    }

    const newSessionId = uuidv4();
    await trx('sessions').insert({
      id: newSessionId,
      user_id: userId,
      machine_id: machineId,
      status: SessionStatus.CREATED,
      options: JSON.stringify(options),
      credits_used: isDemo ? 0 : SESSION_COST,
      // 显式写开始时间：不写的话这一列落到默认值 CURRENT_TIMESTAMP，留下的是时间文本而不是毫秒数，
      // 浏览器启动完成前（最长要等 30 秒）点数监控读到的就是它
      start_time: now,
      created_at: now,
      updated_at: now,
    });

    await trx('machines').where({ id: machineId }).increment('instance_count', 1);

    return { sessionId: newSessionId, createdAt: now };
  });

  logger.info(`创建会话成功: ${sessionId}`);

  // 浏览器是否已启动成功：用来区分"启动失败"和"启动成功后落库 / 建连失败"，只有前者算机器启动失败
  let launchSucceeded = false;
  try {
    logger.info(`向机器 ${machineId} 发送启动浏览器请求 (sessionId: ${sessionId})`);

    const { connectionManager } = await import('./machine-grpc/index.js');
    const launchOptions = { ...options, userId };
    const result = await connectionManager.launchBrowser(machineId, sessionId, launchOptions);
    // 启动成功：清掉这台机器的启动失败计数
    machineBreaker.recordLaunchSuccess(machineId);
    launchSucceeded = true;
    logger.info(`启动浏览器结果: ${JSON.stringify(result)}`);

    const now = new Date();
    // 启动成功回写：机器类型快照 + 远程会话的 provider / 厂商会话 id（PR-2b 的费用流水按它们归属）。
    // 旧机器端 / 本地会话不带 remote_*（线上是 undefined 或默认值 ''），按 null 落库
    await SessionModel.update(sessionId, {
      port: result.port as number,
      status: isWebSocketDirect ? SessionStatus.CONNECTED : SessionStatus.CREATED,
      start_time: now,
      backend_type: machine.backendType,
      remote_provider: result.remote_provider || null,
      remote_session_id: result.remote_session_id || null,
    });

    // 云端用量流水（PR-2b）：启动成功且落点是云端网关时开一条流水（价目快照一并定格）。
    // 内部吞错：记账失败只打 error，绝不能影响建会话
    if (machine.backendType === 'remote') {
      await recordCloudUsageStart({
        sessionId,
        userId,
        machineId,
        schedulingTier: machine.schedulingTier,
        remoteProviders: machine.remoteProviders,
        providerName: result.remote_provider,
        providerSessionId: result.remote_session_id,
        remoteStartedAtMs: result.remote_started_at_ms,
        cloudRequested: options.cloud === true,
      });
    }

    logger.info(`会话已更新并设置开始时间 (${sessionId}): ${now.toISOString()}`);

    await createWebhookEvent(userId, WebhookEventType.SESSION_CREATED, {
      session_id: sessionId,
      created_at: createdAt,
    });

    logger.info(`原始 WebSocket 端点: ${result.browser_ws_endpoint}`);

    let directUrl;

    if (env.PUBLIC_MANAGER_URL) {
      directUrl = `ws://${env.PUBLIC_MANAGER_URL}/ws/connect?sessionId=${sessionId}`;
      logger.info(`使用 Manager 公共 URL 构建 WebSocket 端点: ${directUrl}`);
    } else if (env.PUBLIC_MACHINE_ENDPOINT) {
      directUrl = `ws://${env.PUBLIC_MACHINE_ENDPOINT}?sessionId=${sessionId}`;
      logger.info(`使用公共端点构建 WebSocket 端点: ${directUrl}`);
    } else {
      const machineIp = process.env.NODE_ENV === 'test' ? '127.0.0.1' : machine.ip || 'localhost';
      const proxyPort = machine.proxyPort || 8082;
      directUrl = `ws://${machineIp}:${proxyPort}?sessionId=${sessionId}`;
      logger.info(`使用机器IP构建 WebSocket 端点: ${directUrl}`);
    }

    const machineIp = process.env.NODE_ENV === 'test' ? '127.0.0.1' : machine.ip || 'localhost';
    const proxyPort = machine.proxyPort || 8082;
    const internalTargetUrl = `ws://${machineIp}:${proxyPort}?sessionId=${sessionId}`;

    logger.info(`构建的直接 WebSocket 端点: ${directUrl}`);

    return {
      sessionId,
      status: isWebSocketDirect ? SessionStatus.CONNECTED : SessionStatus.CREATED,
      browserWSEndpoint: result.browser_ws_endpoint,
      directUrl,
      internalTargetUrl,
      machineId,
      isCloud: machine.backendType === 'remote',
      cloudProvider: machine.backendType === 'remote' ? result.remote_provider || null : null,
      created_at: createdAt,
    };
  } catch (error: unknown) {
    // 按启动结果记一笔（会话级错误由熔断器忽略，不计数）。
    // 浏览器已经起来、只是后面落库 / 建连出错时不算机器启动失败
    if (!launchSucceeded) {
      machineBreaker.recordLaunchFailure(machineId, error);
    }
    const errMsg = error instanceof Error ? error.message : String(error);
    // 调用方拿不到可用会话，预扣的点数要退回去（Demo 会话没有预扣）
    if (!isDemo) {
      await refundPreDeductedCredits(sessionId, userId);
    }
    const errorCode = (error as { code?: string }).code;
    if (
      errorCode === 'SHARED_SESSION_EXISTS' ||
      errMsg.includes('活跃的共享数据会话') ||
      errMsg.includes('每个用户同时只能有 1 个共享数据会话')
    ) {
      logger.warn(`共享会话冲突: ${errMsg}`);
      await db('machines').where({ id: machineId }).decrement('instance_count', 1);
      await SessionModel.update(sessionId, { status: SessionStatus.ERROR });
      throw new Error(errMsg);
    }

    await SessionModel.update(sessionId, { status: SessionStatus.ERROR });
    await MachineModel.decrementInstanceCount(machineId);

    logger.error(`会话错误信息: ${errMsg}`);
    logger.error(`启动浏览器实例失败 (sessionId: ${sessionId}):`, error);

    throw new Error(`启动浏览器实例失败: ${errMsg}`);
  }
}

/**
 * 处理会话断开连接
 */
export async function handleSessionDisconnect(sessionId: string, userId: number, machineId: string) {
  try {
    logger.info(`处理会话断开连接 (sessionId: ${sessionId})`);

    const result = await releaseSession({ sessionId, userId, machineId });

    if (result.alreadyDisconnected) {
      logger.info(`会话已经处于断开状态: ${sessionId}`);
      return;
    }

    try {
      logger.info(`向机器 ${machineId} 发送关闭浏览器请求 (sessionId: ${sessionId})`);
      const { connectionManager } = await import('./machine-grpc/index.js');
      await connectionManager.closeBrowser(machineId, sessionId);
    } catch (error: unknown) {
      logger.error(`关闭浏览器失败 (sessionId: ${sessionId}):`, error);
    }

    await createWebhookEvent(userId, WebhookEventType.SESSION_DISCONNECTED, {
      session_id: sessionId,
      disconnected_at: new Date(),
    });

    logger.info(`会话断开处理完成 (${sessionId}): 持续时间=${result.duration}秒, 消耗点数=${result.creditsUsed}点`);
  } catch (error: unknown) {
    logger.error(`处理会话断开连接失败 (sessionId: ${sessionId}):`, error);
    // 重新抛出错误，避免会话释放失败被静默吞掉
    // 调用方可以根据需要进行重试或上报
    throw error;
  }
}
