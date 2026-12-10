/**
 * 远程浏览器 provider 共用的 HTTP 层（PR-3）。
 *
 * 所有对厂商 REST 的请求都走 providerRequest，统一三件事：
 * 1. 超时（默认 15 秒，AbortController）：创建 / 关闭请求都不能无限等，
 *    否则一次厂商挂起会占死整条启动路径；
 * 2. 错误脱敏（硬要求）：抛出的错误只带「状态码 + 厂商错误码」。
 *    token / key、带查询参数的 ws 地址、厂商响应正文都可能被厂商回显，
 *    一律不进错误信息和日志；
 * 3. Retry-After 透传：429 的响应头原样挂到 RemoteProviderHttpError 上，
 *    由冷却模块（provider-cooldown.ts）按 provider 自己的时钟解析。
 */
import { logger } from '@shared/utils/logger.js';

/** 创建 / 关闭请求的超时（毫秒） */
export const PROVIDER_HTTP_TIMEOUT_MS = 15_000;

/**
 * 从网络错误的 message 里去掉 URL 和显式的键值对后返回。
 * fetch 抛出的错误偶尔会带上请求地址（Browserless 这家 token 就在地址查询参数里），
 * 原样进日志等于把密钥写进日志。
 */
export function sanitizeNetworkErrorMessage(message: string): string {
  return message
    .replace(/(?:wss?|https?):\/\/\S+/gi, '[url]')
    .replace(/((?:token|jwt|api[_-]?key|authorization|api[_-]?token)\s*[=:]\s*)\S+/gi, '$1[已脱敏]');
}

/** 从厂商错误响应的 JSON 里提取一个「看着像错误码」的短字段 */
function extractSafeVendorErrorCode(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const root = body as Record<string, unknown>;
  const nested = [
    root.code,
    root.errorCode,
    root.error_code,
    root.errorType,
    (root.error as Record<string, unknown>)?.code,
    (root.errors as Array<Record<string, unknown>>)?.[0]?.code,
  ];
  for (const value of nested) {
    // 只收短字符集（字母数字和 . _ - :），自由文本的 message 一律不收：
    // 厂商的错误描述里可能回显请求内容（含凭据）
    if ((typeof value === 'string' || typeof value === 'number') && /^[A-Za-z0-9._:-]{1,64}$/.test(String(value))) {
      return String(value);
    }
  }
  return undefined;
}

/** 结构化的 HTTP 错误：带状态码和 Retry-After 原始值，冷却模块据此决定冷却多久 */
export class RemoteProviderHttpError extends Error {
  readonly status: number;
  readonly retryAfterRaw?: string;

  constructor(message: string, options: { status: number; retryAfterRaw?: string }) {
    super(message);
    this.name = 'RemoteProviderHttpError';
    this.status = options.status;
    this.retryAfterRaw = options.retryAfterRaw;
  }
}

export interface ProviderHttpResponse {
  readonly status: number;
  readonly ok: boolean;
  /** 取响应头（小写不敏感）；mock 响应可能没有 headers，一律容错 */
  header(name: string): string | undefined;
  /** 解析 JSON 响应体；解析失败（含空 body）返回 null，不抛 */
  json(): Promise<unknown | null>;
}

export interface ProviderRequestOptions {
  /** 这些状态码不算失败（关闭时的 404 = 远端已经没了，当成功） */
  allowedStatuses?: number[];
  /** 超时毫秒数；缺省 PROVIDER_HTTP_TIMEOUT_MS（测试注入小值） */
  timeoutMs?: number;
}

/**
 * 发一次对厂商 REST 的请求。网络错误 / 超时 / 非 2xx（除非在 allowedStatuses 里）
 * 都抛带 provider 名和动作的错误；错误信息只有状态码和安全的厂商错误码。
 */
export async function providerRequest(
  fetchImpl: typeof fetch,
  providerName: string,
  action: string,
  url: string,
  init: RequestInit,
  options: ProviderRequestOptions = {}
): Promise<ProviderHttpResponse> {
  const timeoutMs = options.timeoutMs ?? PROVIDER_HTTP_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let rawResponse: Response;
  try {
    // 用 Promise.race 兜超时：真 fetch 会听 signal 中止，测试注入的 mock 不听，
    // 所以超时必须由我们这边主动 reject，不能只靠 signal
    rawResponse = await new Promise<Response>((resolve, reject) => {
      timer = setTimeout(() => {
        // 先真正取消底层请求再 reject：真 fetch 听 signal，不 abort 的话
        // 底层请求会一直挂到它自己结束，超时只是「不等了」而不是「取消了」
        try {
          controller.abort();
        } catch (_abortError) {
          // abort 理论上不抛；兜一层，别让它挡住下面的 reject
          void _abortError;
        }
        const timeoutError = new Error(`aborted after ${timeoutMs}ms`);
        timeoutError.name = 'AbortError';
        reject(timeoutError);
      }, timeoutMs);
      // 不让这个定时器拖住进程退出
      timer.unref?.();
      // .then(resolve).catch(reject)：reject 已兜住 fetch 的拒绝；写成 .catch 结尾
      // 是为了过仓库的「.then() 必须接 .catch()」安全扫描（它认不出两参 then）
      fetchImpl(url, { ...init, signal: controller.signal })
        .then(resolve)
        .catch(reject);
    });
  } catch (error: unknown) {
    const err = error as Error;
    const isTimeout = err?.name === 'AbortError' || /abort/i.test(err?.message ?? '');
    if (isTimeout) {
      throw new Error(`[remote-browser:${providerName}] ${action}失败（超时 ${timeoutMs}ms）`);
    }
    throw new Error(
      `[remote-browser:${providerName}] ${action}失败（网络错误）: ${sanitizeNetworkErrorMessage(err?.message ?? String(error))}`
    );
  } finally {
    if (timer) clearTimeout(timer);
  }

  const response: ProviderHttpResponse = {
    status: rawResponse.status,
    ok: rawResponse.ok,
    header: (name: string) => rawResponse.headers?.get?.(name) ?? undefined,
    json: async () => {
      try {
        return await rawResponse.json();
      } catch {
        return null;
      }
    },
  };

  if (!response.ok && !options.allowedStatuses?.includes(response.status)) {
    // 响应体可能回显请求内容：只解析出安全的错误码，原始正文绝不进错误信息
    const body = await response.json();
    const vendorCode = extractSafeVendorErrorCode(body);
    const codePart = vendorCode ? ` (厂商错误码: ${vendorCode})` : '';
    throw new RemoteProviderHttpError(
      `[remote-browser:${providerName}] ${action}失败: HTTP ${response.status}${codePart}`,
      {
        status: response.status,
        retryAfterRaw: response.header('retry-after'),
      }
    );
  }
  return response;
}

/** 打一条创建成功的 info 日志（只打 id，不打凭据和 ws 地址） */
export function logSessionCreated(providerName: string, sessionId: string, providerSessionId: string): void {
  logger.info(
    `[remote-browser:${providerName}] 云浏览器会话已创建 (sessionId: ${sessionId}, providerSessionId: ${providerSessionId})`
  );
}

/** 打一条关闭成功的 info 日志 */
export function logSessionClosed(providerName: string, providerSessionId: string): void {
  logger.info(`[remote-browser:${providerName}] 云浏览器会话已关闭 (providerSessionId: ${providerSessionId})`);
}
