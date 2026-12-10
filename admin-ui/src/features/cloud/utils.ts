import { CLOUD_END_REASON_LABEL, CLOUD_PLACEMENT_LABEL, type CloudPlacement, type CloudRange } from './constants';
import type { PricingFormInput, ReconciliationFormInput } from './schemas';
import type {
  CloudOverview,
  CloudPricingItem,
  CloudPricingUpdateBody,
  CloudPlacementStat,
  CloudProviderKindStat,
  CloudProviderRow,
  CloudRangeValue,
  CloudReconciliationUpsertBody,
  CloudTierStat,
  PrioritySegment,
} from './types';

const EMPTY = '—';

// ---------- 金额 ----------

const CURRENCY_SYMBOL: Record<string, string> = {
  USD: '$',
  CNY: '¥',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
};

/** 金额位数：≥1 用 2 位；<1 的值（云端单次费用的常态）最多 4 位再去尾零；更小用 6 位兜底 */
function formatMoneyNumber(value: number): string {
  const abs = Math.abs(value);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  const [intPart, decPart = ''] = abs.toFixed(digits).split('.');
  const trimmed = decPart.length > 2 ? decPart.replace(/0+$/, '') : decPart;
  const dec = trimmed.length >= 2 ? trimmed : trimmed.padEnd(2, '0');
  return `${new Intl.NumberFormat('zh-CN').format(Number(intPart))}.${dec}`;
}

/**
 * 定点金额 + 币种 → 展示文本。约定只做格式化，不做算术。
 * 单次云端会话费用很小（$0.0175 这个量级），要显示够用的位数；0 显示「0」；未知币种显示 ISO 码。
 */
export function formatCloudMoney(amount: number | null | undefined, currency: string): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return EMPTY;
  if (amount === 0) return '0';
  const symbol = CURRENCY_SYMBOL[currency] ?? `${currency} `;
  const abs = formatMoneyNumber(Math.abs(amount));
  return amount < 0 ? `-${symbol}${abs}` : `${symbol}${abs}`;
}

/** 费用差额（只做减法）：厂商认的 − 我们记的；厂商侧缺数时返回 null */
export function formatCostDifference(ourCost: number, reportedCost: number | null, currency: string): string | null {
  if (reportedCost === null) return null;
  return formatCloudMoney(reportedCost - ourCost, currency);
}

// ---------- 时长 ----------

/** 时长 → 「59 秒」「1 分 05 秒」「2 小时 03 分」（计费精确到秒，分 / 秒两位补零） */
export function formatCloudDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return EMPTY;
  const total = Math.floor(seconds);
  if (total < 60) return `${total} 秒`;
  const hours = Math.floor(total / 3600);
  const padded = (value: number): string => `${value}`.padStart(2, '0');
  if (hours > 0) {
    const minutes = Math.floor((total % 3600) / 60);
    return `${hours} 小时 ${padded(minutes)} 分`;
  }
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  return `${minutes} 分 ${padded(secs)} 秒`;
}

/** 在跑的会话（endedAt 为空）时长文案：已运行 N 秒（在跑） */
export function formatRunningDuration(seconds: number | null | undefined): string {
  const total = typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `已运行 ${formatCloudDuration(total)}（在跑）`;
}

// ---------- 分钟 ↔ 秒（价目表单用） ----------

/** 表单里的「分钟」→ 秒（整数；非法输入返回 null）。0.5 分钟 = 30 秒 */
export function minutesToSeconds(minutes: string | number | null | undefined): number | null {
  if (minutes === null || minutes === undefined || minutes === '') return null;
  const value = typeof minutes === 'number' ? minutes : Number(minutes.trim());
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 60);
}

/** 秒 → 表单里给人看的分钟文本（去尾零；空值/null 返回空串表示「没有」） */
export function secondsToMinutesText(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  const minutes = seconds / 60;
  const rounded = Math.round(minutes * 1000) / 1000;
  return `${rounded}`;
}

// ---------- 时间范围 ----------

/** UTC 日历日期（YYYY-MM-DD）。接口的 from / to 和总览的 daily.date 都按 UTC 日界 */
function utcDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 3600 * 1000);
}

/**
 * 时间范围预设 → 接口参数。自定义用 URL 里带过来的 from / to（schema 已校验格式），
 * 其余按「现在」换算：今天 = 今天；近 7 / 30 天含当天；本月从 1 号到今天。
 */
export function resolveCloudRange(range: CloudRange, custom: CloudRangeValue | null, now: Date): CloudRangeValue {
  if (range === 'custom' && custom?.from && custom?.to) return { from: custom.from, to: custom.to };
  const today = utcDateString(now);
  if (range === 'today') return { from: today, to: today };
  if (range === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  const back = range === '30d' ? -29 : -6;
  return { from: utcDateString(addUtcDays(now, back)), to: today };
}

// ---------- 优先级条 ----------

const TIER_ORDER = ['primary', 'overflow', 'fallback'] as const;

function toSegments(
  entries: {
    key: string;
    label: string;
    description?: string;
    sessions: number;
    seconds: number;
    filterValue?: string;
  }[]
): PrioritySegment[] {
  const total = entries.reduce((sum, item) => sum + item.sessions, 0);
  return entries.map((item) => ({
    ...item,
    percent: total > 0 ? Math.round((item.sessions / total) * 100) : 0,
  }));
}

/** 按调度档位的横条段：主力 / 扩容 / 兜底三档全画（0 也画）；流水接口没有按档筛选的参数，段不可点 */
export function buildTierSegments(byTier: CloudTierStat[]): PrioritySegment[] {
  const statOf = new Map(byTier.map((item) => [item.schedulingTier, item]));
  return toSegments(
    TIER_ORDER.map((tier) => ({
      key: tier,
      label: TIER_LABEL[tier],
      sessions: statOf.get(tier)?.sessions ?? 0,
      seconds: statOf.get(tier)?.seconds ?? 0,
    }))
  );
}

const TIER_LABEL: Record<(typeof TIER_ORDER)[number], string> = {
  primary: '主力',
  overflow: '扩容',
  fallback: '兜底',
};

/** 按放置方式的横条段（TODO(PR-2b)：契约还没有 byPlacement，缺失时返回空数组、页面上省略这一行） */
export function buildPlacementSegments(byPlacement: CloudPlacementStat[]): PrioritySegment[] {
  const statOf = new Map(byPlacement.map((item) => [item.placement, item]));
  return toSegments(
    (['cloud_only', 'auto'] as const).map((placement) => ({
      key: placement,
      label: CLOUD_PLACEMENT_LABEL[placement],
      sessions: statOf.get(placement)?.sessions ?? 0,
      seconds: statOf.get(placement)?.seconds ?? 0,
      filterValue: placement,
    }))
  );
}

/**
 * 优先级条下面的人话总结：先按档位（只列非零档，含占比），再按放置方式。
 * 例：「兜底档 12 个（80%）、扩容档 3 个；其中 13 个是本地满了自动落到云端的，2 个是点名要云端的」。
 */
export function buildPrioritySummary(tiers: PrioritySegment[], placements: PrioritySegment[]): string {
  const sessionTotal = tiers.reduce((sum, item) => sum + item.sessions, 0);
  if (sessionTotal === 0) return '所选区间内没有云端会话';

  const tierParts = tiers
    .filter((item) => item.sessions > 0)
    .map((item) => `${item.label}档 ${item.sessions} 个（${item.percent}%）`);

  const auto = placements.find((item) => item.key === 'auto')?.sessions ?? 0;
  const cloudOnly = placements.find((item) => item.key === 'cloud_only')?.sessions ?? 0;
  const placementParts: string[] = [];
  if (auto > 0) placementParts.push(`${auto} 个是本地满了自动落到云端的`);
  if (cloudOnly > 0) placementParts.push(`${cloudOnly} 个是点名要云端的`);

  const tierSentence = tierParts.length > 0 ? tierParts.join('、') : '区间内的云端会话不属于任何已知档位';
  return placementParts.length > 0 ? `${tierSentence}；其中 ${placementParts.join('，')}` : tierSentence;
}

/**
 * TODO(PR-2b)：总览契约还没有 byPlacement，PR-2b 合并后这个兜底可以删掉。
 * 契约里出现之前，用一次宽松读取（缺字段 / 形状不对都按空数组处理），页面照常渲染。
 */
export function readByPlacement(overview: CloudOverview): CloudPlacementStat[] {
  const raw = (overview as { byPlacement?: unknown }).byPlacement;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is CloudPlacementStat => {
    if (typeof item !== 'object' || item === null) return false;
    const candidate = item as { placement?: unknown; sessions?: unknown; seconds?: unknown };
    return (
      typeof candidate.placement === 'string' &&
      typeof candidate.sessions === 'number' &&
      typeof candidate.seconds === 'number'
    );
  });
}

// ---------- provider 表 ----------

/** 价目 × 区间统计按 providerKind 拼行：只出现 kind 顺序按价目列表，区间里多出来的 kind 排在后面 */
export function buildProviderRows(pricing: CloudPricingItem[], stats: CloudProviderKindStat[]): CloudProviderRow[] {
  const statOf = new Map(stats.map((item) => [item.providerKind, item]));
  const rows: CloudProviderRow[] = pricing.map((item) => ({
    providerKind: item.providerKind,
    displayName: item.displayName || item.providerKind,
    pricing: item,
    stat: statOf.get(item.providerKind) ?? null,
  }));
  for (const stat of stats) {
    if (rows.some((row) => row.providerKind === stat.providerKind)) continue;
    rows.push({ providerKind: stat.providerKind, displayName: stat.providerKind, pricing: null, stat });
  }
  return rows;
}

export type QuotaView =
  | { kind: 'unlimited'; text: string }
  | { kind: 'none'; text: string }
  | { kind: 'ok'; percent: number; text: string }
  | { kind: 'over'; percent: number; text: string };

/**
 * 「今日已用 / 每日额度」的视图：额度取每日免费额度，没有再取每日预算，都没有 = 不限。
 * 额度为空或 0 时不画进度条（unlimited / none 两种视图都不出条），超额钳到 100、不出现负数。
 */
export function buildQuotaView(
  usedSeconds: number,
  freeDailySeconds: number | null,
  dailyBudgetSeconds: number | null
): QuotaView {
  const used = Math.max(0, Math.floor(usedSeconds));
  // 免费额度没配或配了 0 都算「没有」→ 回落到每日预算；预算 0 = 明确的「没有额度」
  const freeQuota = freeDailySeconds !== null && freeDailySeconds > 0 ? freeDailySeconds : null;
  const limit = freeQuota ?? dailyBudgetSeconds;
  if (limit === null) return { kind: 'unlimited', text: '不限' };
  if (limit === 0) return { kind: 'none', text: `今日已用 ${used} 秒 · 每日额度 0` };
  const percent = Math.round((used / limit) * 100);
  if (percent > 100) return { kind: 'over', percent: 100, text: `已用 ${used} / ${limit} 秒（超额）` };
  return { kind: 'ok', percent, text: `已用 ${used} / ${limit} 秒` };
}

/** 重置时刻文案：「UTC 0 点重置」 */
export function formatQuotaResetHour(hour: number): string {
  return `UTC ${hour} 点重置`;
}

/** 没配价目：单价为 0 且没有任何免费额度 */
export function isPricingMissing(item: CloudPricingItem): boolean {
  return item.pricePerHour === 0 && item.freeDailySeconds === null && item.freeMonthlySeconds === null;
}

// ---------- 趋势 ----------

/** 补全区间内每一天（没有数据的天补 0，不跳过）；区间按 UTC 日界展开 */
export function buildDailySeries(
  daily: CloudOverview['daily'],
  range: CloudRangeValue
): Array<{ date: string; sessions: number; seconds: number; estimatedCost: number }> {
  const byDate = new Map(daily.map((item) => [item.date, item]));
  const series: CloudOverview['daily'] = [];
  const startMs = Date.parse(`${range.from}T00:00:00.000Z`);
  const endMs = Date.parse(`${range.to}T00:00:00.000Z`);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs > endMs) return [...daily];
  // 上限 400 天：自定义区间给得太离谱时不再往下铺，避免渲染爆炸
  for (let ms = startMs, i = 0; ms <= endMs && i < 400; ms += 24 * 3600 * 1000, i += 1) {
    const date = new Date(ms).toISOString().slice(0, 10);
    const hit = byDate.get(date);
    series.push({
      date,
      sessions: hit?.sessions ?? 0,
      seconds: hit?.seconds ?? 0,
      estimatedCost: hit?.estimatedCost ?? 0,
    });
  }
  return series;
}

// ---------- 结束原因 ----------

/** 结束原因 → 中文含义；没见过的值原样返回英文，不报错 */
export function endReasonLabel(reason: string | null | undefined): string {
  if (!reason) return EMPTY;
  return CLOUD_END_REASON_LABEL[reason] ?? reason;
}

/** 流水行的放置方式文案；未知值原样显示 */
export function placementLabel(placement: string): string {
  return CLOUD_PLACEMENT_LABEL[placement as CloudPlacement] ?? placement;
}

// ---------- 提交体 ----------

/** 表单字段（字符串形状）→ 数字；空串换 null（= 没有 / 不限） */
function toNumber(value: string | number, fallback: number | null = null): number | null {
  const text = typeof value === 'number' ? `${value}` : value.trim();
  if (text === '') return fallback;
  return Number(text);
}

/** 表单字段（字符串形状）→ 非负整数秒；空串换 null */
function toSecondsOrNull(value: string | number): number | null {
  const num = toNumber(value);
  return num === null ? null : Math.round(num);
}

/**
 * 价目表单 → PUT 请求体：只带改动过的字段（后端是 upsert 语义），清空的额度 / 链接 / 备注传 null。
 * 表单里的数字都是字符串形状（schema 只校验不换算），换算集中在这里，回填是 toFormValues 的逆过程。
 * 返回空对象表示没有任何改动，调用方可以据此阻止提交。
 */
export function buildPricingPatch(current: CloudPricingItem, values: PricingFormInput): CloudPricingUpdateBody {
  const body: CloudPricingUpdateBody = {};
  const displayName = values.displayName.trim();
  if (displayName !== current.displayName) body.displayName = displayName;
  const currency = values.currency.trim();
  if (currency !== current.currency) body.currency = currency;
  const pricePerHour = toNumber(values.pricePerHour, 0);
  if (pricePerHour !== null && pricePerHour !== current.pricePerHour) body.pricePerHour = pricePerHour;
  const billingIncrement = toSecondsOrNull(values.billingIncrementSeconds);
  if (billingIncrement !== null && billingIncrement !== current.billingIncrementSeconds) {
    body.billingIncrementSeconds = billingIncrement;
  }
  const freeDaily = toSecondsOrNull(values.freeDailySeconds);
  if (freeDaily !== current.freeDailySeconds) body.freeDailySeconds = freeDaily;
  const freeMonthly = toSecondsOrNull(values.freeMonthlySeconds);
  if (freeMonthly !== current.freeMonthlySeconds) body.freeMonthlySeconds = freeMonthly;
  const resetHour = toNumber(values.quotaResetHourUtc, 0);
  if (resetHour !== null && resetHour !== current.quotaResetHourUtc) body.quotaResetHourUtc = resetHour;
  const dailyBudget = toSecondsOrNull(values.dailyBudgetSeconds);
  if (dailyBudget !== current.dailyBudgetSeconds) body.dailyBudgetSeconds = dailyBudget;
  const nextSourceUrl = values.sourceUrl.trim() === '' ? null : values.sourceUrl.trim();
  if (nextSourceUrl !== current.sourceUrl) body.sourceUrl = nextSourceUrl;
  const nextNotes = values.notes.trim() === '' ? null : values.notes.trim();
  if (nextNotes !== current.notes) body.notes = nextNotes;
  return body;
}

/** 录入对账表单 → POST 请求体：没抄到的厂商数字显式传 null（同一家同一期再次提交 = 更新） */
export function buildReconciliationBody(values: ReconciliationFormInput): CloudReconciliationUpsertBody {
  const reportedSeconds = toSecondsOrNull(values.reportedSeconds);
  const reportedCost = toNumber(values.reportedCost);
  const note = values.note.trim();
  return {
    period: values.period.trim(),
    providerKind: values.providerKind.trim(),
    reportedSeconds,
    reportedCost,
    note: note === '' ? null : note,
  };
}
