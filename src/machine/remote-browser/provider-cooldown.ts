/**
 * 远程浏览器 provider 的「失败后冷却」（PR-3）。
 *
 * 为什么需要：selector 只看 canAccept（并发 / 预算 / 凭据），一家厂商出问题
 * （额度用完的 429、5xx、鉴权失效的 401/403）时下一次还会选它，连续失败会把
 * 整台网关送进管理端的启动失败熔断，连累其它正常的 provider。
 * 这里加一层进程内冷却：createSession 失败 → 该 provider 冷却一段时间，
 * 期间 canAccept 返回拒绝；成功一次清零。状态只在内存里，重启即清。
 *
 * 冷却时长：
 * - 默认 60 秒（网络错误、5xx、429 没带 Retry-After 等）；
 * - 响应带 Retry-After 就按它（上限 1 小时，厂商说等多久就等多久）；
 * - 401 / 403 这类鉴权错误 10 分钟（密钥失效时重试没有意义，还容易触发风控）。
 *
 * reason 里只有状态码和剩余秒数，绝不含密钥 / 带凭据的地址 / 厂商响应正文。
 */

/** 默认冷却时长（毫秒）：网络错误 / 5xx / 429 无 Retry-After */
export const DEFAULT_COOLDOWN_MS = 60_000;
/** 鉴权类错误（401 / 403）的冷却时长（毫秒） */
export const AUTH_FAILURE_COOLDOWN_MS = 600_000;
/** Retry-After 的冷却上限（毫秒）：厂商给的值再大也不超过 1 小时 */
export const MAX_COOLDOWN_MS = 3_600_000;

export interface ProviderCooldownOptions {
  /** 测试注入用时钟 */
  now?: () => number;
  /** 覆盖默认冷却时长（毫秒），测试用 */
  defaultCooldownMs?: number;
  /** 覆盖鉴权错误冷却时长（毫秒），测试用 */
  authFailureCooldownMs?: number;
  /** 覆盖 Retry-After 上限（毫秒），测试用 */
  maxCooldownMs?: number;
}

/**
 * 解析 Retry-After 头。HTTP 语义允许两种格式：
 * - delta-seconds（整数秒）；
 * - HTTP-date（如 `Wed, 21 Oct 2026 07:28:00 GMT`）。
 * 解析不了返回 null（调用方按默认时长冷却）；日期在过去返回 0（立即重试）。
 */
export function parseRetryAfterSeconds(raw: string | null | undefined, nowMs: number): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, Math.round((dateMs - nowMs) / 1000));
  }
  return null;
}

export interface CooldownFailureInfo {
  /** 触发失败时的 HTTP 状态码（网络错误没有） */
  status?: number;
  /** 响应里 Retry-After 头的原始值（用 provider 自己的时钟在这里解析） */
  retryAfterRaw?: string;
}

export class ProviderCooldown {
  private readonly now: () => number;
  private readonly defaultCooldownMs: number;
  private readonly authFailureCooldownMs: number;
  private readonly maxCooldownMs: number;

  /** 冷却截止时刻（ms）；0 = 不在冷却中 */
  private untilMs = 0;
  /** 上次失败的简短原因（HTTP 429 / 鉴权失败），只用于 canAccept 的拒绝说明 */
  private lastFailureSummary = '';

  constructor(options: ProviderCooldownOptions = {}) {
    this.now = options.now ?? Date.now;
    this.defaultCooldownMs = options.defaultCooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.authFailureCooldownMs = options.authFailureCooldownMs ?? AUTH_FAILURE_COOLDOWN_MS;
    this.maxCooldownMs = options.maxCooldownMs ?? MAX_COOLDOWN_MS;
  }

  /**
   * 记一次创建失败并进入冷却。info 不传（或没有状态码）按默认时长处理。
   * 传入的 error 里若带有结构化的状态码 / Retry-After（RemoteProviderHttpError），
   * 调用方也可以直接把 error 对象传进来。
   */
  noteFailure(info?: CooldownFailureInfo | unknown): void {
    let status: number | undefined;
    let retryAfterRaw: string | undefined;
    if (info && typeof info === 'object') {
      const candidate = info as { status?: unknown; retryAfterRaw?: unknown };
      if (typeof candidate.status === 'number') status = candidate.status;
      if (typeof candidate.retryAfterRaw === 'string') retryAfterRaw = candidate.retryAfterRaw;
    }

    let durationMs: number;
    let summary: string;
    if (status === 401 || status === 403) {
      durationMs = this.authFailureCooldownMs;
      summary = `鉴权失败 HTTP ${status}`;
    } else {
      const retryAfterSeconds = parseRetryAfterSeconds(retryAfterRaw, this.now());
      if (retryAfterSeconds !== null) {
        // 厂商明确说了等多久：照办，但封顶 1 小时
        durationMs = Math.min(retryAfterSeconds * 1000, this.maxCooldownMs);
      } else {
        durationMs = this.defaultCooldownMs;
      }
      summary = status !== undefined ? `HTTP ${status}` : '网络错误';
    }
    this.untilMs = this.now() + durationMs;
    this.lastFailureSummary = summary;
  }

  /** 记一次创建成功：冷却清零 */
  noteSuccess(): void {
    this.untilMs = 0;
    this.lastFailureSummary = '';
  }

  /**
   * 现在是否处于冷却中。冷却时返回 { ok: false, reason }；
   * reason 只有状态码 / 剩余秒数，可以原样进日志和 NoRemoteCapacityError。
   */
  check(): { ok: true } | { ok: false; reason: string } {
    const nowMs = this.now();
    if (nowMs >= this.untilMs) {
      return { ok: true };
    }
    const remainingSeconds = Math.ceil((this.untilMs - nowMs) / 1000);
    const cause = this.lastFailureSummary ? `，上次失败: ${this.lastFailureSummary}` : '';
    return { ok: false, reason: `创建失败后冷却中（剩余 ${remainingSeconds} 秒${cause}）` };
  }
}
