import { format, formatDistanceToNowStrict, isValid } from 'date-fns';
import { zhCN } from 'date-fns/locale';

type DateInput = string | Date | null | undefined;

const EMPTY = '—';

function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return isValid(d) ? d : null;
}

/** 2026-12-07 11:20:41（本地时区） */
export function formatDateTime(value: DateInput): string {
  const d = toDate(value);
  return d ? format(d, 'yyyy-MM-dd HH:mm:ss') : EMPTY;
}

/** 2026-12-07 */
export function formatDate(value: DateInput): string {
  const d = toDate(value);
  return d ? format(d, 'yyyy-MM-dd') : EMPTY;
}

/** 3 分钟前 */
export function formatRelativeTime(value: DateInput): string {
  const d = toDate(value);
  return d ? formatDistanceToNowStrict(d, { addSuffix: true, locale: zhCN }) : EMPTY;
}

/** 秒数 → 「45 秒」「12 分钟」「3 小时 5 分」「2 小时」（分钟为 0 时省略） */
export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return EMPTY;
  if (seconds < 60) return `${Math.floor(seconds)} 秒`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? (minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`) : `${minutes} 分钟`;
}

/** 字节 → 「842 B」「12.5 KB」「1.2 GB」 */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return EMPTY;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/** 千分位数字 */
export function formatNumber(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return EMPTY;
  return new Intl.NumberFormat('zh-CN').format(value);
}

/** 百分比（传入 0–100 的数） */
export function formatPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return EMPTY;
  return `${Math.round(value)}%`;
}

/** 长字符串截短：前 head 位 + 省略号 */
export function shortId(value: string | null | undefined, head = 8): string {
  if (!value) return EMPTY;
  return value.length > head ? `${value.slice(0, head)}…` : value;
}

/** API Key 掩码：前 4 位 + •••• + 后 4 位 */
export function maskApiKey(value: string | null | undefined): string {
  if (!value) return EMPTY;
  return value.length > 12 ? `${value.slice(0, 4)}••••${value.slice(-4)}` : '••••';
}

/** 任意 JSON → 缩进 2 格的文本 */
export function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? '';
  } catch {
    return '（无法展示的内容）';
  }
}
