import { logger } from '@shared/utils/logger.js';
import type { Knex } from 'knex';
import type { RemoteProviderDescriptor } from '@shared/types/index.js';
import { RemoteUsageModel } from '../models/remote/remote-usage.model.js';

/**
 * 云端用量流水的接入层（PR-2b）：给会话生命周期调用，内部吞错，
 * 绝不影响建会话 / 结算主流程——流水记账失败只打 error 日志。
 */

export interface RecordCloudUsageStartParams {
  sessionId: string;
  userId: number;
  machineId: string | null;
  /** 会话落点机器的档位（派发时的快照） */
  schedulingTier: string;
  /** 这台机器自报的 provider 列表 */
  remoteProviders: RemoteProviderDescriptor[] | null;
  /** 会话行回写的 remote_provider；空 = 不是云端会话，不开记录 */
  providerName: string | null | undefined;
  providerSessionId: string | null | undefined;
  /** 机器端上报的厂商创建时刻（管理端解出来是十进制字符串） */
  remoteStartedAtMs: number | string | undefined;
  /** 请求是否显式 cloud: true */
  cloudRequested: boolean;
}

/**
 * 开记录（createBrowserSession 启动成功后调用）。
 * 只对云端会话生效（providerName 为空直接跳过）；失败打 error 不上抛，建会话继续。
 */
export async function recordCloudUsageStart(params: RecordCloudUsageStartParams): Promise<void> {
  try {
    await RemoteUsageModel.openForSession(params);
  } catch (error: unknown) {
    logger.error(`记录云端用量流水失败（不影响会话）(sessionId: ${params.sessionId}):`, error);
  }
}

/**
 * 关记录（终态结算里调用）。endReason 传结这条流水的原因；
 * 只对有流水的会话生效（本地会话查不到流水，自然跳过）；失败打 error 不上抛。
 *
 * @returns 这次是否真的关了记录
 */
export async function settleCloudUsage(
  sessionId: string,
  endReason: string,
  options: { trx?: Knex.Transaction | Knex; now?: Date } = {}
): Promise<boolean> {
  try {
    return await RemoteUsageModel.settleForSession(sessionId, endReason, options);
  } catch (error: unknown) {
    logger.error(`结算云端用量流水失败（不影响会话结算）(sessionId: ${sessionId}):`, error);
    return false;
  }
}

/** 重开（保活期内重连）。失败打 error 不上抛。 */
export async function reopenCloudUsage(sessionId: string, now: Date = new Date()): Promise<boolean> {
  try {
    return await RemoteUsageModel.reopenForSession(sessionId, now);
  } catch (error: unknown) {
    logger.error(`重开云端用量流水失败 (sessionId: ${sessionId}):`, error);
    return false;
  }
}

/**
 * 断开后确认是被回收的（markReclaimedAfterDisconnect）：把已结流水的 end_reason 改成回收原因，
 * 只动原因、时长和钱不动。失败打 error 不上抛。
 */
export async function markCloudUsageReclaimed(sessionId: string, reclaimReason: string): Promise<boolean> {
  try {
    return await RemoteUsageModel.updateEndReasonAfterReclaim(sessionId, reclaimReason);
  } catch (error: unknown) {
    logger.error(`改写云端用量流水结束原因失败 (sessionId: ${sessionId}):`, error);
    return false;
  }
}
