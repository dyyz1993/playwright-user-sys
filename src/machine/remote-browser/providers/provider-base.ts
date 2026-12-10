/**
 * 四个新 provider（kernel / browserbase / hyperbrowser / browserless）共用的基类（PR-3）。
 *
 * 把每个 provider 都要有的三块本地状态收拢到这里，子类只写各家的 REST 差异：
 * 1. 活跃会话计数（并发上限）；
 * 2. 当日预算记账（dailyBudgetMinutes：会话关闭时把运行分钟数累进当日用量）；
 * 3. 失败后冷却（provider-cooldown.ts），canAccept 的检查顺序：冷却 → 并发 → 预算。
 *
 * 预算口径与 cloudflare.ts 一致：进程内累计、UTC 日切清零、重启归零（对账是后续项）。
 */
import { ProviderCooldown } from '../provider-cooldown.js';
import type {
  RemoteBrowserProvider,
  RemoteCapacityCheck,
  RemoteProviderCreateOptions,
  RemoteProviderSession,
} from '../provider.js';

export interface ProviderBaseOptions {
  name: string;
  maxConcurrent: number;
  /** 当日（UTC）累计运行分钟数预算；用完就拒绝新会话 */
  dailyBudgetMinutes?: number;
  /** 测试注入用时钟 */
  now?: () => number;
}

function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** 非 browserless kind 的会话总时长默认值（秒）；browserless 免费档上限 120（见 browserless.ts） */
export const DEFAULT_MAX_SESSION_SECONDS = 600;

export abstract class BaseRemoteBrowserProvider implements RemoteBrowserProvider {
  readonly name: string;
  abstract readonly kind: RemoteBrowserProvider['kind'];
  readonly maxConcurrent: number;

  protected readonly now: () => number;
  protected readonly cooldown: ProviderCooldown;

  /** 当日（UTC）累计运行分钟数预算；用完就拒绝新会话 */
  private readonly dailyBudgetMinutes?: number;
  /** 活跃的 providerSessionId 集合 */
  private readonly active = new Set<string>();
  /** providerSessionId → 会话启动时刻，closeSession 时累计当日用量 */
  private readonly sessionStarts = new Map<string, number>();
  /** 当日已用运行分钟数（UTC 日切时清零） */
  private usedMinutesToday = 0;
  private usageDay: string;

  protected constructor(options: ProviderBaseOptions) {
    this.name = options.name;
    this.maxConcurrent = options.maxConcurrent;
    this.dailyBudgetMinutes = options.dailyBudgetMinutes;
    this.now = options.now ?? Date.now;
    this.cooldown = new ProviderCooldown({ now: options.now });
    this.usageDay = utcDay(this.now());
  }

  activeCount(): number {
    return this.active.size;
  }

  /** 子类必须实现：在 provider 上创建一个远程浏览器会话（见 RemoteBrowserProvider 的注释） */
  abstract createSession(options: RemoteProviderCreateOptions): Promise<RemoteProviderSession>;

  /** 子类必须实现：关闭 provider 侧的远程会话，必须幂等 */
  abstract closeSession(providerSessionId: string): Promise<void>;

  canAccept(): RemoteCapacityCheck {
    // 冷却最先查：厂商明确说了「现在别来」时，并发和预算再空也没意义
    const cooldownCheck = this.cooldown.check();
    if (!cooldownCheck.ok) {
      return cooldownCheck;
    }
    if (this.active.size >= this.maxConcurrent) {
      return { ok: false, reason: `并发已满 (${this.active.size}/${this.maxConcurrent})` };
    }
    if (this.dailyBudgetMinutes !== undefined) {
      // 查询口径也要过日切：跨天后的第一笔判断必须看到「用量已清零」
      this.rollUsageDayIfNeeded();
      if (this.usedMinutesToday >= this.dailyBudgetMinutes) {
        return {
          ok: false,
          reason: `当日预算已用完 (${this.usedMinutesToday}/${this.dailyBudgetMinutes} 分钟)`,
        };
      }
    }
    return { ok: true };
  }

  /** 子类在 createSession 拿到远端会话后调用：登记活跃计数和用量计时 */
  protected trackSessionCreated(providerSessionId: string): void {
    this.active.add(providerSessionId);
    this.sessionStarts.set(providerSessionId, this.now());
  }

  /**
   * 子类在 closeSession 里调用（无论远端关闭是否成功都要调，本地记账不能漏）：
   * 活跃数回落 + 运行时长累进当日预算（分钟，向上取整到 0.1 分钟）。
   */
  protected trackSessionClosed(providerSessionId: string): void {
    const startedAt = this.sessionStarts.get(providerSessionId);
    this.sessionStarts.delete(providerSessionId);
    this.active.delete(providerSessionId);
    if (startedAt === undefined) return;
    this.rollUsageDayIfNeeded();
    const elapsedMinutes = Math.max(0, (this.now() - startedAt) / 60_000);
    this.usedMinutesToday += Math.round(elapsedMinutes * 10) / 10;
  }

  /** UTC 日切：跨天后把当日用量清零（canAccept 与关闭记账共用同一道） */
  private rollUsageDayIfNeeded(): void {
    const today = utcDay(this.now());
    if (today !== this.usageDay) {
      this.usageDay = today;
      this.usedMinutesToday = 0;
    }
  }
}
