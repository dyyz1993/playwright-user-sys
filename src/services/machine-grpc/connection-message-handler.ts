import { logger } from '@shared/utils/logger.js';
import { MachineModel } from '../../models/machine.model.js';
import type { UpdateMachineInput } from '../../models/machine.model.js';
import { noteHeartbeat, noteHeartbeatSessionList } from '../machine-heartbeat-tracker.service.js';
import { settleCloudUsage, reopenCloudUsage } from '../cloud-usage-ledger.service.js';
import { calculateCreditsUsed } from '@shared/utils/credits-calculator.js';
import type { ConnectionCommands } from './connection-commands.js';
import type {
  MachineMessage,
  Heartbeat,
  SessionScreenshot,
  SessionScreenshotFailed,
  SessionStatusUpdate,
} from '../../shared/types/grpc.js';
import {
  heartbeatSchema,
  sessionScreenshotSchema,
  sessionScreenshotFailedSchema,
  sessionStatusUpdateSchema,
  describeZodError,
} from './schemas.js';
import { screenshotWaiters } from '../screenshot-waiter.service.js';

/**
 * 机器端「主动回收 / 空闲超时」关闭会话时上报的原因，取值见 src/shared/types/grpc.ts 的 SessionCloseReason。
 * 这些关闭和「客户端断开」不同：浏览器是被管理端 / 机器端为了腾资源关掉的，会话应按过期结算。
 * 不在这个集合里的原因按普通关闭处理（见 closed 分支）。
 */
const RECLAIM_REASONS: readonly string[] = ['idle_timeout', 'resource_pressure'];

export class ConnectionMessageHandler {
  constructor(private commands: ConnectionCommands) {}

  async handle(machineId: string, message: MachineMessage): Promise<void> {
    try {
      logger.debug(`收到机器消息 (${machineId}): ${JSON.stringify(message)}`);

      // gRPC 端口没有鉴权，machine 上报的内容一律先过 schema；不合法的消息 warn + 忽略，不让流崩掉。
      // 其中 session_status.duration 直接进计费，非法值必须在这里拦住。
      if (message.heartbeat) {
        const parsed = heartbeatSchema.safeParse(message.heartbeat);
        if (!parsed.success) {
          logger.warn(`忽略不合法的心跳消息 (${machineId}): ${describeZodError(parsed.error)}`);
          return;
        }
        await this.handleHeartbeat(machineId, parsed.data);
      } else if (message.session_status) {
        const parsed = sessionStatusUpdateSchema.safeParse(message.session_status);
        if (!parsed.success) {
          logger.warn(`忽略不合法的会话状态消息 (${machineId}): ${describeZodError(parsed.error)}`);
          return;
        }
        await this.handleSessionStatus(machineId, parsed.data);
      } else if (message.session_screenshot) {
        const parsed = sessionScreenshotSchema.safeParse(message.session_screenshot);
        if (!parsed.success) {
          logger.warn(`忽略不合法的会话截图消息 (${machineId}): ${describeZodError(parsed.error)}`);
          return;
        }
        await this.handleSessionScreenshot(machineId, parsed.data);
      } else if (message.session_screenshot_failed) {
        const parsed = sessionScreenshotFailedSchema.safeParse(message.session_screenshot_failed);
        if (!parsed.success) {
          logger.warn(`忽略不合法的会话截图失败消息 (${machineId}): ${describeZodError(parsed.error)}`);
          return;
        }
        await this.handleSessionScreenshotFailed(machineId, parsed.data);
      } else {
        logger.warn(`收到未知类型的消息 (${machineId}): ${JSON.stringify(message)}`);
      }
    } catch (error: unknown) {
      logger.error(`处理机器消息时出错 (${machineId}):`, error);
    }
  }

  private async handleHeartbeat(machineId: string, heartbeat: Heartbeat): Promise<void> {
    // 先记下收到心跳的时刻（分配会话时用它判断机器指标是否新鲜），后面的落库失败不影响
    noteHeartbeat(machineId);
    // 心跳里的活跃会话列表也记一份（兜底清理 sweeper 用来判断「机器端还有没有这个会话」）
    noteHeartbeatSessionList(machineId, heartbeat.active_session_ids);
    let summaryName: string | undefined;
    let maxSessions: number = heartbeat.active_sessions;
    /**
     * 本条心跳的指标是否过载（以及原因），由阈值判断给出。
     * 阈值判断自己出错时为 undefined，汇总日志里如实写 unknown，不冒充 false
     */
    let overload: { overloaded: boolean; reason: string } | undefined;
    /**
     * 宿主机全局 CPU（%）。只用来在实例数相同的机器之间降权，不参与过载判定。
     * proto 里是 double，旧机器端没发时线上是 0：按未知（undefined）处理，不降权、日志里不打
     */
    let hostCpuUsage: number | undefined;
    try {
      logger.debug(`收到心跳 (${machineId}): ${JSON.stringify(heartbeat)}`);

      // 先把心跳写进内存，再去碰数据库：数据库断连 / 拿连接卡住时，
      // 内存里的 last_heartbeat 也必须是新的，否则 checkMachineStatus 会把活着的机器误判为离线
      const { memoryStore } = await import('../memory-store.service.js');
      hostCpuUsage = heartbeat.host_cpu_usage && heartbeat.host_cpu_usage > 0 ? heartbeat.host_cpu_usage : undefined;
      const metrics = { ...heartbeat };
      delete metrics.host_cpu_usage;
      memoryStore.touchMachineHeartbeat(
        machineId,
        hostCpuUsage === undefined ? metrics : { ...metrics, host_cpu_usage: hostCpuUsage }
      );

      const machine = await MachineModel.findById(machineId);

      logger.debug(`findById 返回: machine=${machine ? '存在' : 'null'}`);

      // 汇总日志里的「会话 x/y」和机器名用；查不到机器时退回内存态。只给日志用，取不到也不能影响心跳
      try {
        summaryName = machine?.hostname;
        maxSessions =
          machine?.maxInstances ?? memoryStore.getMachine(machineId)?.max_sessions ?? heartbeat.active_sessions;
      } catch {
        // 保持默认值
      }

      if (machine) {
        logger.debug(`machine.grpcPort=${machine.grpcPort}`);

        memoryStore.updateMachineStatus({
          machine_id: machineId,
          name: machine.hostname,
          ip: machine.ip,
          grpc_port: machine.grpcPort || 50052,
          proxy_port: machine.proxyPort || 8080,
          cpu_usage: heartbeat.cpu_usage,
          memory_usage: heartbeat.memory_usage,
          ...(hostCpuUsage === undefined ? {} : { host_cpu_usage: hostCpuUsage }),
          disk_space: heartbeat.disk_usage || 0,
          active_sessions: heartbeat.active_sessions,
          max_sessions: machine.maxInstances,
          last_heartbeat: new Date(),
        });
      } else {
        logger.warn(`机器 ${machineId} 在数据库中不存在，跳过内存更新`);
      }

      const updateData: UpdateMachineInput = {
        cpuUsage: heartbeat.cpu_usage,
        memoryUsage: heartbeat.memory_usage,
        status: 'online',
      };
      // 心跳带磁盘使用率时一并落库（此前 machines.disk_usage 一直没有写入）
      if (heartbeat.disk_usage !== undefined && Number.isFinite(heartbeat.disk_usage)) {
        updateData.diskUsage = heartbeat.disk_usage;
      }
      await MachineModel.update(machineId, updateData);

      logger.debug(`机器状态已更新 (${machineId})`);

      // 心跳对账：机器上已不存在的会话由管理端兜底结算（旧机器端心跳不带列表，内部会跳过）
      try {
        const { reconcileMachineSessions } = await import('../session-timeout.service.js');
        await reconcileMachineSessions(machineId, heartbeat);
      } catch (error: unknown) {
        logger.error(`心跳对账失败 (${machineId}):`, error);
      }
    } catch (error: unknown) {
      logger.error(`处理心跳时出错 (${machineId}):`, error);
    }

    // 指标落库之后再校正实例数（issue #76）：以前直接拿 active_sessions 无条件覆盖，会把"刚创建、
    // 浏览器还在启动"的会话预留抹掉导致超发；现在取 max(库内活跃会话, 机器上报) 且防并发丢更新。
    // 出错只记日志，不影响心跳其余处理
    try {
      await MachineModel.syncInstanceCount(machineId, heartbeat.active_sessions);
    } catch (error: unknown) {
      logger.error(`按心跳校正实例数失败 (${machineId}):`, error);
    }

    // 把心跳里的会话最后活动时间落库（issue #107）。同样是附加动作：出错只记日志
    try {
      const { syncSessionLastActivity } = await import('../session-activity.service.js');
      await syncSessionLastActivity(machineId, heartbeat);
    } catch (error: unknown) {
      logger.error(`心跳更新会话最后活动时间失败 (${machineId}):`, error);
    }

    // 机器持续过载时回收空闲会话（issue #100）。放在最后：它是附加动作，出错不能影响上面的指标落库和实例数校正
    try {
      const { handleHeartbeatOverload } = await import('../session-reclaim.service.js');
      overload = await handleHeartbeatOverload(machineId, heartbeat);
    } catch (error: unknown) {
      logger.error(`心跳触发空闲会话回收失败 (${machineId}):`, error);
    }

    // 机器级汇总日志（issue #107）：一行看清这台机器的容量、过载和各类累计次数
    try {
      const { logCapacityHeartbeat } = await import('../capacity-stats.service.js');
      const { pairSessionLastActivity } = await import('../session-activity.service.js');
      // 空闲时长用机器端自己的时钟算（心跳时间戳 - 活动时间戳），机器和管理端时钟不一致也不影响
      const machineNow = heartbeat.timestamp;
      const idleValues = pairSessionLastActivity(heartbeat).map((pair) =>
        Math.max(0, machineNow - pair.lastActivityMs)
      );
      logCapacityHeartbeat({
        machineId,
        machineName: summaryName,
        activeSessions: heartbeat.active_sessions,
        maxSessions,
        overloaded: overload?.overloaded ?? 'unknown',
        overloadReason: overload?.reason,
        hostCpuUsage,
        maxIdleMs: idleValues.length > 0 ? Math.max(...idleValues) : undefined,
      });
    } catch (error: unknown) {
      logger.error(`输出容量心跳日志失败 (${machineId}):`, error);
    }
  }

  private async handleSessionScreenshot(machineId: string, screenshot: SessionScreenshot): Promise<void> {
    const { session_id, screenshot_url } = screenshot;
    try {
      logger.info(`收到会话截图更新 (${machineId}, ${session_id}): ${screenshot_url}`);

      const { SessionModel } = await import('../../models/session/index.js');
      const session = await SessionModel.findById(session_id);
      if (!session) {
        logger.warn(`会话不存在 (${session_id})`);
        return;
      }

      await SessionModel.update(session_id, { screenshot_url });
      // 库更新成功之后唤醒等这个会话新截图的请求（管理端截图接口），让它们马上读到新地址
      screenshotWaiters.wake(session_id);
      logger.info(`会话截图已更新 (${session_id}): ${screenshot_url}`);
    } catch (error: unknown) {
      logger.error(`处理会话截图更新时出错 (${machineId}, ${session_id}):`, error);
    }
  }

  /**
   * 机器端截图失败回报：没有新图也唤醒等待者，截图接口随后照旧返回会话上现有的图，
   * 不用白等到上限（FIX-D）。只唤醒 + warn，不落库。
   */
  private async handleSessionScreenshotFailed(machineId: string, failed: SessionScreenshotFailed): Promise<void> {
    logger.warn(`机器回报会话截图失败 (${machineId}, ${failed.session_id})`);
    screenshotWaiters.wake(failed.session_id);
  }

  private async handleSessionStatus(machineId: string, status: SessionStatusUpdate): Promise<void> {
    const { SessionModel } = await import('../../models/session/index.js');
    const { UserModel } = await import('../../models/user.model.js');
    const { SessionStatus } = await import('@shared/types/index.js');
    const { createWebhookEvent } = await import('../../utils/webhook.js');
    const { WebhookEventType } = await import('@shared/types/index.js');

    const { session_id, status: sessionStatus, duration: reportedDuration } = status;
    try {
      let duration = reportedDuration;
      logger.info(
        `收到会话状态更新 (${machineId}, ${session_id}): ${sessionStatus}, 持续时间: ${duration}秒, 数据源: 机器端` +
          (status.reason ? `, 原因: ${status.reason}` : '')
      );

      const session = await SessionModel.findById(session_id);
      if (!session) {
        logger.warn(`会话不存在 (${session_id})`);
        // 会话行已不存在（被清理/删除）时无法按会话递减计数；机器此时上报的是终态，
        // 用机器此刻的真实活跃数校正一次，避免 instance_count 与实际浏览器数脱节后被当成可用容量。
        if (sessionStatus === 'closed' || sessionStatus === 'error') {
          const machine = await MachineModel.findById(machineId);
          const { memoryStore } = await import('../memory-store.service.js');
          const active = memoryStore.getMachine(machineId)?.active_sessions;
          if (machine && typeof active === 'number' && machine.instanceCount !== active) {
            await MachineModel.update(machineId, { instanceCount: active });
            logger.info(`会话不存在，按机器活跃数校正实例计数 (${machineId}): ${machine.instanceCount} -> ${active}`);
          }
        }
        return;
      }

      if (duration === 0 && session.start_time) {
        const now = new Date();
        const startTime = new Date(session.start_time);
        const calculatedDuration = Math.floor((now.getTime() - startTime.getTime()) / 1000);

        if (calculatedDuration > 0) {
          duration = calculatedDuration;
          logger.info(
            `会话状态更新: 根据开始时间计算持续时间 (${session_id}): 开始时间=${startTime.toISOString()}, 当前时间=${now.toISOString()}, 持续时间=${duration}秒`
          );
        }
      }

      switch (sessionStatus) {
        case 'connected':
          const now = new Date();

          if (session.status === SessionStatus.DISCONNECTED) {
            await MachineModel.incrementInstanceCount(machineId);
            logger.info(`会话在保活期内重连，已恢复机器实例计数 (${machineId}, ${session_id})`);
            // 云端用量流水（PR-2b）：断开时已结过一段，重连要重新打开同一条流水（段起点拨到现在），
            // 再结束时按「已结合计 + 本段」累加时长，后一段才不会漏记
            if (session.backend_type === 'remote') {
              await reopenCloudUsage(session_id, now);
            }
          }

          if (session.start_time) {
            await SessionModel.update(session_id, {
              status: SessionStatus.CONNECTED,
            });
            logger.info(`会话已有开始时间，不覆盖 (${session_id}): ${new Date(session.start_time).toISOString()}`);
          } else {
            await SessionModel.update(session_id, {
              status: SessionStatus.CONNECTED,
              start_time: now,
            });
            logger.info(`会话设置开始时间 (${session_id}): ${now.toISOString()}`);
          }

          await createWebhookEvent(session.user_id, WebhookEventType.SESSION_CONNECTED, {
            session_id,
            connected_at: new Date(),
          });

          logger.info(`用户已连接到会话，开始计费 (${session_id})`);
          break;

        case 'disconnected':
          await SessionModel.markDisconnected(session_id, duration);
          logger.info(`机器端报告用户已断开会话连接，已调用 markDisconnected 完成扣费 (${session_id})`);
          break;

        case 'active':
          const minutes = calculateCreditsUsed(duration);

          if (session.duration > 0 || session.credits_used > 0) {
            const newDuration = Math.max(session.duration, duration);
            const newCreditsUsed = Math.max(session.credits_used, minutes);

            await SessionModel.update(session_id, {
              duration: newDuration,
              credits_used: newCreditsUsed,
            });

            logger.info(
              `会话活动更新，保留最大值 (${session_id}): 持续时间=${newDuration}秒, 消耗点数=${newCreditsUsed}点`
            );
          } else {
            await SessionModel.update(session_id, {
              duration,
              credits_used: minutes,
            });

            logger.info(`会话活动更新 (${session_id}): 持续时间=${duration}秒, 消耗点数=${minutes}点`);
          }

          const user = await UserModel.findById(session.user_id);

          if (user && user.credits < minutes) {
            logger.warn(`用户点数不足 (${session.user_id}), 剩余: ${user.credits}, 已使用: ${minutes}点`);

            this.commands.sendCloseBrowserCommand(machineId, session_id);

            await createWebhookEvent(session.user_id, WebhookEventType.CREDITS_DEPLETED, {
              session_id,
              credits_remaining: user.credits,
              credits_used: minutes,
            });
          } else if (user && user.credits < minutes + 5) {
            await createWebhookEvent(session.user_id, WebhookEventType.CREDITS_LOW, {
              session_id,
              credits_remaining: user.credits,
              credits_used: minutes,
            });
          }

          logger.info(`会话活动更新 (${session_id}): 连接时长 ${duration}秒, 已使用 ${minutes}点`);
          break;

        case 'closed':
          const closeReason = status.reason;
          const isReclaimed = closeReason !== undefined && RECLAIM_REASONS.includes(closeReason);

          // 任意终态都已是结算完毕的会话：不再重复扣费，也不重复递减机器实例计数
          if (
            session.status === SessionStatus.DISCONNECTED ||
            session.status === SessionStatus.ERROR ||
            session.status === SessionStatus.EXPIRED ||
            session.status === SessionStatus.COMPLETED
          ) {
            // 例外：刚被回收的会话。机器端回收时会关浏览器，客户端连接先断，disconnected 可能先到一步
            // （apiKey 直连路径上是管理端自己结算的）。带回收原因的 closed 说明它其实是被回收的：
            // 改记为 expired + 原因并补发 session.expired；计费和实例计数保持断开结算时的值
            if (session.status === SessionStatus.DISCONNECTED && isReclaimed) {
              const reclaimed = await SessionModel.markReclaimedAfterDisconnect(session_id, closeReason);
              if (reclaimed) {
                await createWebhookEvent(session.user_id, WebhookEventType.SESSION_EXPIRED, {
                  session_id,
                  duration: reclaimed.duration ?? 0,
                  expired_at: new Date(),
                  reason: closeReason,
                });
                logger.info(`会话断开后确认是被回收的（${closeReason}），已改记为过期 (${session_id})`);
              }
            }
            logger.info(`会话已是终态，跳过重复处理 (${session_id}), 当前状态: ${session.status}`);
            break;
          }

          if (session.status === SessionStatus.CREATED && !isReclaimed) {
            // 从未接入过就关闭：与管理端巡检保持同一结果（expired + session.expired）。
            // 机器端已自行关闭，不再通知关浏览器；动态 import 避免 machine-grpc ↔ session-timeout 的循环加载。
            // reason（如 remote_disconnected）传下去：会话行记进 error_message，流水照抄进 end_reason
            const { settleExpiredSession } = await import('../session-timeout.service.js');
            await settleExpiredSession(
              { id: session_id, user_id: session.user_id, machine_id: session.machine_id },
              { duration, notifyMachine: false, ...(closeReason !== undefined ? { reason: closeReason } : {}) }
            );
            logger.info(`从未接入的浏览器实例已关闭，已按过期结算完成扣费 (${session_id})`);
            break;
          }

          if (isReclaimed) {
            // 空闲被回收（含从未接入就被回收的）：浏览器已经关了，会话按过期结算并记下原因
            // （expired + session.expired(带 reason)），
            // 不走下面的「客户端断开」。duration 传 0 = 按 start_time 算墙钟时长，和点数监控的口径一致；
            // 不用机器上报的「客户端附着时长」，那个通常更短。
            // 回收 RPC 的响应也会结算同一个会话（session-reclaim.service）：两条路径谁先到不确定，
            // 靠 markExpired 的终态守卫保证只结算一次、只发一次事件
            const { settleExpiredSession } = await import('../session-timeout.service.js');
            await settleExpiredSession(
              { id: session_id, user_id: session.user_id, machine_id: session.machine_id },
              { duration: 0, notifyMachine: false, reason: closeReason }
            );
            logger.info(`会话因 ${closeReason} 被回收，已按过期结算完成扣费 (${session_id})`);
            break;
          }

          // 实例计数由 markDisconnected 事务内递减，这里不再额外递减。
          // 机器端带 reason（如网关到厂商的 CDP 连接断开时上报 closed + remote_disconnected）就照抄进流水，
          // 不带按普通断开记 disconnected（展开保持「无 reason 时恰好两个参数」，调用形态与从前一致）
          await SessionModel.markDisconnected(
            session_id,
            duration,
            ...(closeReason !== undefined ? [{ endReason: closeReason }] : [])
          );

          await createWebhookEvent(session.user_id, WebhookEventType.SESSION_DISCONNECTED, {
            session_id,
            duration,
            disconnected_at: new Date(),
          });

          logger.info(`浏览器实例已关闭，已调用 markDisconnected 完成扣费 (${session_id})`);
          break;

        case 'error':
          const errorMinutes = calculateCreditsUsed(duration);

          if (session.duration > 0 || session.credits_used > 0) {
            await SessionModel.update(session_id, {
              status: SessionStatus.ERROR,
              end_time: new Date(),
            });
            logger.info(
              `会话已有持续时间和消耗点数，只更新状态和结束时间 (${session_id}): 持续时间=${session.duration}秒, 消耗点数=${session.credits_used}点`
            );
          } else {
            await SessionModel.update(session_id, {
              status: SessionStatus.ERROR,
              end_time: new Date(),
              duration,
              credits_used: errorMinutes,
            });
            logger.info(
              `会话没有持续时间和消耗点数，更新所有字段 (${session_id}): 持续时间=${duration}秒, 消耗点数=${errorMinutes}点`
            );
          }

          await MachineModel.decrementInstanceCount(machineId);

          // 云端用量流水（PR-2b）：机器上报的错误 / 远端连接断开。机器端在 reason 里带的原因
          // （如 remote_disconnected）照抄进 end_reason，没带按 remote_disconnected；幂等可重复调用
          if (session.backend_type === 'remote') {
            await settleCloudUsage(session_id, status.reason || 'remote_disconnected');
          }

          await createWebhookEvent(session.user_id, WebhookEventType.SESSION_ERROR, {
            session_id,
            duration,
            error_at: new Date(),
          });

          logger.info(`会话出错，计费完成 (${session_id}): ${duration}秒, ${errorMinutes}点`);
          break;
      }
    } catch (error: unknown) {
      logger.error(`处理会话状态更新时出错 (${machineId}, ${status.session_id}):`, error);
    }
  }
}
