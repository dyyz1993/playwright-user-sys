/**
 * 「会话已结束」的拒绝信号（issue #108）。
 *
 * 客户端拿 CDP 的 WebSocket 有两条路：直连机器端代理，或经管理端 `/ws/connect?sessionId=…` 转发。
 * 以前会话结束后再连，是先接受 TCP / 升级请求、在代理层失败并记一条 ERROR，客户端只知道「连不上」，
 * 于是每分钟重连一次。这里约定：握手阶段就回一个结构化的 HTTP 响应，两条路用同一套。
 *
 * ## 为什么是 410 Gone
 * 410 的语义是「资源已永久消失、不要重试」，和 404（可能只是暂时没找到）、5xx（稍后重试）都不同。
 * 通用 HTTP / WebSocket 客户端不理解我们的私有头和正文，也认得 410： puppeteer / playwright 连
 * `browserWSEndpoint` 失败时会把这个状态码原样抛出来，浏览器访问同一个地址也直接看到「Gone」。
 * 只有 5xx / 连接被拒才值得重试，所以选 410。
 *
 * ## 约定
 * - 状态码：410
 * - 头：
 *   - `X-Session-Ended`：`session_not_found`（机器端：本机没有这个会话）或 `session_ended`（管理端：会话已是终态）
 *   - `X-Session-Status`：终态（`expired` / `error` / `completed` / 超过保活期的 `disconnected`），只有管理端给
 *   - `X-Session-Reason`：结束原因（会话的 error_message），有才给
 * - 正文：`{"error":"<同 X-Session-Ended>","message":"<人看的文案>"}`，另有 `sessionId` / `status` / `reason`（有才给）
 */

import { SessionStatus } from '../types/index.js';

export const SESSION_ENDED_STATUS_CODE = 410;

export const SESSION_ENDED_HEADER = 'X-Session-Ended';
export const SESSION_STATUS_HEADER = 'X-Session-Status';
export const SESSION_REASON_HEADER = 'X-Session-Reason';

export const SESSION_ENDED_KIND = {
  /** 机器端不认识这个会话 id（从没建过、已回收，或机器端重启过） */
  NOT_FOUND: 'session_not_found',
  /** 管理端看到会话已经是终态 */
  ENDED: 'session_ended',
} as const;

export type SessionEndedKind = (typeof SESSION_ENDED_KIND)[keyof typeof SESSION_ENDED_KIND];

export const SESSION_ENDED_MESSAGES: Record<SessionEndedKind, string> = {
  [SESSION_ENDED_KIND.NOT_FOUND]: '会话不存在或已结束，请重新创建会话',
  [SESSION_ENDED_KIND.ENDED]: '会话已结束，不能重连，请重新创建会话',
};

/** 响应头里能放的字符：可见 ASCII。error_message 可能是中文，进不了头，只在正文里给全文 */
const HEADER_VALUE_MAX_LENGTH = 200;

export interface SessionEndedSignal {
  kind: SessionEndedKind;
  sessionId?: string;
  /** 终态，只有管理端按数据库状态拒绝时才有 */
  status?: SessionStatus;
  /** 结束原因（会话的 error_message），有才给 */
  reason?: string;
}

export interface SessionEndedResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

/** 头值只保留可见 ASCII：Node 往响应头里写非 Latin-1 字符会直接抛错，换行还能拆出一个新头 */
export function toHeaderValue(value: string): string {
  // 控制字符（含换行）直接去掉：不能让人靠它们在头里再拆出一行
  const withoutControlChars = [...value]
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code > 0x1f && code !== 0x7f;
    })
    .join('');
  return (
    withoutControlChars
      .replace(/[^\x20-\x7e]/g, '?')
      // 先替换再截断，保证不会留下半个转义
      .slice(0, HEADER_VALUE_MAX_LENGTH)
      .trim() || '?'
  );
}

/** 把拒绝信号拼成一条完整的 HTTP 响应（状态行 + 头 + 正文），给升级阶段直接写回 socket 用 */
export function buildSessionEndedResponse(signal: SessionEndedSignal): SessionEndedResponse {
  const payload: Record<string, string> = {
    error: signal.kind,
    message: SESSION_ENDED_MESSAGES[signal.kind],
  };
  const headers: Record<string, string> = {
    'X-Session-Ended': signal.kind,
  };

  if (signal.sessionId) {
    // sessionId 进过 SESSION_ID_PATTERN 校验才走到这里；这里是最后一道防线
    headers['X-Session-Id'] = toHeaderValue(signal.sessionId);
    payload.sessionId = signal.sessionId;
  }
  if (signal.status) {
    headers['X-Session-Status'] = toHeaderValue(signal.status);
    payload.status = signal.status;
  }
  if (signal.reason) {
    headers['X-Session-Reason'] = toHeaderValue(signal.reason);
    payload.reason = signal.reason;
  }

  const body = JSON.stringify(payload);
  return {
    statusCode: SESSION_ENDED_STATUS_CODE,
    headers: {
      ...headers,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body)),
      Connection: 'close',
    },
    body,
  };
}

const REASON_PHRASES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  410: 'Gone',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

export function formatHttpResponse(response: SessionEndedResponse): string {
  const phrase = REASON_PHRASES[response.statusCode] || 'Unknown';
  const headerLines = Object.entries(response.headers)
    .map(([name, value]) => `${name}: ${toHeaderValue(value)}`)
    .join('\r\n');
  return `HTTP/1.1 ${response.statusCode} ${phrase}\r\n${headerLines}\r\n\r\n${response.body}`;
}

/**
 * 升级请求的响应是不是「会话已结束」。两个条件都算（状态码，或约定的头）：
 * 中间如果有代理改写了状态码，头还在；头被剥掉，410 还在。
 */
export function isSessionEndedUpgrade(status: number, endedHeader: string | null | undefined): boolean {
  return (
    status === SESSION_ENDED_STATUS_CODE ||
    endedHeader === SESSION_ENDED_KIND.NOT_FOUND ||
    endedHeader === SESSION_ENDED_KIND.ENDED
  );
}

/** 从响应头里读出拒绝信号（管理端直拒时带 status / reason）；不是「会话已结束」返回 null */
export function sessionEndedFromResponse(
  status: number,
  getHeader: (name: string) => string | null | undefined
): SessionEndedSignal | null {
  const kind = getHeader(SESSION_ENDED_HEADER);
  if (!isSessionEndedUpgrade(status, kind)) return null;
  const signal: SessionEndedSignal = { kind: (kind as SessionEndedKind) || SESSION_ENDED_KIND.ENDED };
  const sessionStatus = getHeader(SESSION_STATUS_HEADER);
  if (sessionStatus) signal.status = sessionStatus as SessionStatus;
  const reason = getHeader(SESSION_REASON_HEADER);
  if (reason) signal.reason = reason;
  const sessionId = getHeader('X-Session-Id');
  if (sessionId) signal.sessionId = sessionId;
  return signal;
}

const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  SessionStatus.EXPIRED,
  SessionStatus.ERROR,
  SessionStatus.COMPLETED,
]);

export interface SessionEndVerdict {
  ended: boolean;
  /** 终态（expired / error / completed / 超过保活期的 disconnected） */
  status?: SessionStatus;
  /** 怎么判断出来的 */
  because?: 'terminal_status' | 'keepalive_expired';
}

/**
 * 按管理端数据库里的会话状态判断「是否已明确结束」。
 *
 * `disconnected` 不是终态：客户端断开后有保活期，期内可以重连回同一个会话。所以：
 * - expired / error / completed → 已结束
 * - disconnected → 超过保活期才算结束；保活期时长不知道（配置读不到）或断开时间缺失 → 拿不准，不算结束
 * - created / connected → 没结束
 *
 * 拿不准一律返回「没结束」：调用法照旧转发，由机器端（真正持有浏览器的那个）去判。
 */
export function classifySessionEnd(
  status: SessionStatus | string | undefined,
  disconnectedAt: Date | string | null | undefined,
  keepaliveMs: number | null | undefined,
  now: number = Date.now()
): SessionEndVerdict {
  if (status && TERMINAL_STATUSES.has(status)) {
    return { ended: true, status: status as SessionStatus, because: 'terminal_status' };
  }
  if (status !== SessionStatus.DISCONNECTED) {
    return { ended: false };
  }
  if (typeof keepaliveMs !== 'number' || !(keepaliveMs > 0)) {
    return { ended: false };
  }
  if (disconnectedAt === null || disconnectedAt === undefined || disconnectedAt === '') {
    return { ended: false };
  }
  const disconnectedTime =
    disconnectedAt instanceof Date ? disconnectedAt.getTime() : new Date(disconnectedAt as string).getTime();
  if (!Number.isFinite(disconnectedTime)) {
    return { ended: false };
  }
  if (now - disconnectedTime < keepaliveMs) {
    return { ended: false };
  }
  return { ended: true, status: SessionStatus.DISCONNECTED, because: 'keepalive_expired' };
}

const SENSITIVE_KEY_MARKERS = [
  'apikey',
  'token',
  'password',
  'passwd',
  'secret',
  'authorization',
  'credential',
  'signature',
  'privatekey',
  'sessionkey',
];

/** 键名归一（去掉 - 和 _、小写）后判断是不是凭证类参数：apiKey / api_key / access_token / password … */
export function isSensitiveQueryKey(key: string): boolean {
  const normalized = key.replace(/[-_]/g, '').toLowerCase();
  return SENSITIVE_KEY_MARKERS.some((marker) => normalized.includes(marker)) || normalized.endsWith('key');
}

const REDACTED = '***';

/**
 * 把 URL 里可能带凭证的查询参数打码，用于写日志。路径和其它参数（比如 sessionId）原样保留。
 * 解析不了的 URL 整个不输出（里面什么都有可能）。
 */
export function redactUrl(rawUrl: string | null | undefined): string {
  if (!rawUrl) return '';
  let parsed: URL;
  try {
    // 只取路径 / 查询串 / 片段，基准地址只是为了让相对 URL 能解析
    parsed = new URL(rawUrl, 'http://redact.invalid');
  } catch {
    return '[unparseable-url]';
  }
  const kept: string[] = [];
  parsed.searchParams.forEach((value, key) => {
    kept.push(`${encodeURIComponent(key)}=${isSensitiveQueryKey(key) ? REDACTED : encodeURIComponent(value)}`);
  });
  const search = kept.length > 0 ? `?${kept.join('&')}` : '';
  return `${parsed.pathname}${search}${parsed.hash ? `#${REDACTED}` : ''}`;
}
