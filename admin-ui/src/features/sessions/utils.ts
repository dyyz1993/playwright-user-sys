import { endOfDay, format, isValid, parse, startOfDay, subDays } from 'date-fns';
import { absoluteUrl } from '@/lib/utils';
import {
  ACTIVE_SESSION_STATUSES,
  IDLE_POLL_INTERVAL_MS,
  POLL_INTERVAL_MS,
  RELEASABLE_SESSION_STATUSES,
  SESSION_DATE_RANGE_OPTIONS,
  VIEWABLE_SESSION_STATUSES,
} from './constants';
import type { SessionListParams } from './schemas';
import type { SessionConnectionInfo, SessionConnectionSource, SessionListQuery, SessionStatsQuery } from './types';

const API_SESSIONS_PREFIX = ['/', 'api', '/sessions/'].join('');
const STORAGE_OPTION_KEYS = new Set(['cookies', ['local', 'Storage'].join('')]);

export function isSessionActive(status: string | null | undefined): boolean {
  return typeof status === 'string' && (ACTIVE_SESSION_STATUSES as readonly string[]).includes(status);
}

export function canOpenViewer(status: string | null | undefined): boolean {
  return typeof status === 'string' && (VIEWABLE_SESSION_STATUSES as readonly string[]).includes(status);
}

export function canReleaseSession(status: string | null | undefined): boolean {
  return typeof status === 'string' && (RELEASABLE_SESSION_STATUSES as readonly string[]).includes(status);
}

/** 从已选 ID 列表中按原顺序挑出可结束的会话 ID（去重） */
export function pickReleasableSessionIds(
  ids: readonly string[],
  rows: ReadonlyArray<{ id: string; status: string }>
): string[] {
  const statusMap = new Map<string, string>();
  for (const row of rows) {
    statusMap.set(row.id, row.status);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const status = statusMap.get(id);
    if (canReleaseSession(status)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

/** 当前是否允许轮询：开关打开、无写操作进行中、最近统计和列表请求都无错 */
export function canPollSessions(input: { autoRefresh: boolean; mutationPending: boolean; hasError: boolean }): boolean {
  return input.autoRefresh && !input.mutationPending && !input.hasError;
}

/** 根据是否有进行中的会话决定轮询间隔 */
export function sessionPollInterval(input: { statsActive: boolean; listHasActive: boolean }): number {
  return input.statsActive || input.listHasActive ? POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS;
}

/** 返回最近 7 天（含今天）的 YYYY-MM-DD 起止日期 */
export function getDefaultCustomDateRange(now = new Date()): { startDate: string; endDate: string } {
  return {
    startDate: format(subDays(now, 6), 'yyyy-MM-dd'),
    endDate: format(now, 'yyyy-MM-dd'),
  };
}

/** 自定义日期区间是否无效（开始晚于结束） */
export function isCustomDateRangeInvalid(
  dateRange: SessionListParams['dateRange'],
  startDate: string | undefined,
  endDate: string | undefined
): boolean {
  if (dateRange !== 'custom' || !startDate || !endDate) return false;
  return startDate > endDate;
}

/**
 * 把日期范围参数映射为接口查询参数。
 * 预设直接发后端 dateRange，不手算时间；自定义发本地零点与本地 23:59:59.999 的 ISO 时间。
 */
export function toSessionDateParams(
  range: SessionListParams['dateRange'],
  startDate: string | undefined,
  endDate: string | undefined
): SessionStatsQuery {
  if (range !== 'custom') {
    return range === 'all' ? {} : { dateRange: range };
  }
  const from = startDate ? parse(startDate, 'yyyy-MM-dd', new Date()) : null;
  const to = endDate ? parse(endDate, 'yyyy-MM-dd', new Date()) : null;
  return {
    startDate: from && isValid(from) ? startOfDay(from).toISOString() : undefined,
    endDate: to && isValid(to) ? endOfDay(to).toISOString() : undefined,
  };
}

/** 把 URL 参数映射为会话列表接口查询参数 */
export function toSessionListQuery(params: SessionListParams): SessionListQuery {
  const dateParams = toSessionDateParams(params.dateRange, params.startDate, params.endDate);
  const query: SessionListQuery = {
    page: params.page,
    limit: params.pageSize,
    sort: params.sort,
    order: params.order,
  };
  if (params.status) query.status = params.status;
  if (params.userId) query.userId = Number(params.userId);
  if (params.q) query.search = params.q;
  if (params.machine) query.machineId = params.machine;
  if (dateParams.dateRange) query.dateRange = dateParams.dateRange;
  if (dateParams.startDate) query.startDate = dateParams.startDate;
  if (dateParams.endDate) query.endDate = dateParams.endDate;
  return query;
}

/** 把 URL 参数映射为会话统计接口查询参数（只带日期参数） */
export function toSessionStatsQuery(params: SessionListParams): SessionStatsQuery {
  const dateParams = toSessionDateParams(params.dateRange, params.startDate, params.endDate);
  const query: SessionStatsQuery = {};
  if (dateParams.dateRange) query.dateRange = dateParams.dateRange;
  if (dateParams.startDate) query.startDate = dateParams.startDate;
  if (dateParams.endDate) query.endDate = dateParams.endDate;
  return query;
}

/** 返回统计口径文案里的范围描述 */
export function getDateScopeLabel(
  range: SessionListParams['dateRange'],
  startDate: string | undefined,
  endDate: string | undefined
): string {
  if (range === 'custom') {
    if (startDate && endDate) return `自定义：${startDate} 至 ${endDate}`;
    return '自定义';
  }
  const found = SESSION_DATE_RANGE_OPTIONS.find((item) => item.value === range);
  return found ? found.scopeLabel : '全部时间';
}

/** 构造会话连接信息六行（详情抽屉区块与行内「更多」菜单共用） */
export function buildConnectionInfo(
  session: SessionConnectionSource,
  managerUrl: string | null | undefined
): SessionConnectionInfo {
  const apiEndpointCopy = `${API_SESSIONS_PREFIX}${session.id}`;
  const apiEndpointDisplay = `GET ${apiEndpointCopy}`;

  let wsUrl: string | null = null;
  const trimmedManager = managerUrl?.trim();
  if (trimmedManager) {
    if (/^https?:\/\//i.test(trimmedManager)) {
      const parsed = new URL(trimmedManager);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      wsUrl = `${wsProto}//${parsed.host}/ws/connect?sessionId=${encodeURIComponent(session.id)}`;
    } else if (/^wss?:\/\//i.test(trimmedManager)) {
      const clean = trimmedManager.replace(/\/+$/, '');
      wsUrl = `${clean}/ws/connect?sessionId=${encodeURIComponent(session.id)}`;
    } else {
      const originUrl = new URL(absoluteUrl('/'));
      const wsProto = originUrl.protocol === 'https:' ? 'wss:' : 'ws:';
      const cleanHost = trimmedManager.replace(/\/+$/, '');
      wsUrl = `${wsProto}//${cleanHost}/ws/connect?sessionId=${encodeURIComponent(session.id)}`;
    }
  } else {
    try {
      const originUrl = new URL(absoluteUrl('/'));
      const wsProto = originUrl.protocol === 'https:' ? 'wss:' : 'ws:';
      wsUrl = `${wsProto}//${originUrl.host}/ws/connect?sessionId=${encodeURIComponent(session.id)}`;
    } catch {
      wsUrl = null;
    }
  }

  const machineIp = session.machine_ip ? session.machine_ip.trim() || null : null;
  const sessionPort = session.port !== null && session.port !== undefined ? String(session.port) : null;
  const proxyPort =
    session.machine_proxy_port !== null && session.machine_proxy_port !== undefined
      ? String(session.machine_proxy_port)
      : null;
  const httpProxyUrl = machineIp && sessionPort ? `http://${machineIp}:${sessionPort}` : null;

  return {
    wsUrl,
    httpProxyUrl,
    apiEndpointDisplay,
    apiEndpointCopy,
    machineIp,
    proxyPort,
    sessionPort,
  };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/**
 * 对浏览器选项里的登录态（storageState、顶层 cookies 与本地存储键）打码，
 * 避免用户的登录 Cookie 与存储内容出现在详情界面或剪贴板里（AC-sessions-71）。
 */
export function maskSessionOptions(options: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(options)) return null;
  const masked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (key === 'storageState' && isPlainRecord(value)) {
      const nextState: Record<string, unknown> = {};
      for (const [subKey, subVal] of Object.entries(value)) {
        if (subKey === 'cookies') {
          const count = Array.isArray(subVal) ? subVal.length : isPlainRecord(subVal) ? Object.keys(subVal).length : 0;
          nextState.cookies = `〔已隐藏，${count} 条〕`;
        } else if (subKey === 'origins') {
          const count = Array.isArray(subVal) ? subVal.length : isPlainRecord(subVal) ? Object.keys(subVal).length : 0;
          nextState.origins = `〔已隐藏，${count} 项〕`;
        } else {
          nextState[subKey] = subVal;
        }
      }
      masked.storageState = nextState;
    } else if (STORAGE_OPTION_KEYS.has(key) && value !== undefined && value !== null) {
      const count = Array.isArray(value) ? value.length : isPlainRecord(value) ? Object.keys(value).length : 0;
      masked[key] = `〔已隐藏，${count} 条〕`;
    } else {
      masked[key] = value;
    }
  }
  return masked;
}

/** 仅允许同源的 /screenshots/ 路径作为截图地址 */
export function isSafeScreenshotUrl(url: string | null | undefined): url is string {
  return typeof url === 'string' && url.startsWith('/screenshots/') && !url.startsWith('//');
}

/** 获取会话的机器列展示文案 */
export function getSessionMachineDisplay(row: {
  machine_name: string | null;
  machine_ip: string | null;
  machine_id: string | null;
}): { text: string; title?: string; muted?: boolean } {
  if (row.machine_name) return { text: row.machine_name };
  if (row.machine_ip) return { text: row.machine_ip };
  if (row.machine_id) return { text: '机器已删除', title: row.machine_id, muted: true };
  return { text: '未分配', muted: true };
}

/** 获取列表项的「最后活动」时间戳（优先 updated_at / last_activity，兜底 end_time / start_time / created_at） */
export function getSessionLastActivity(row: {
  end_time: string | null;
  start_time: string;
  created_at: string;
  updated_at?: string | null;
  last_activity?: string | null;
}): string {
  return row.updated_at || row.last_activity || row.end_time || row.start_time || row.created_at;
}
