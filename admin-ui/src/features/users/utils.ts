import { ApiError, toApiError } from '@/api/errors';
import { ACTIVE_SESSIONS_ERROR_CODE, ACTIVE_SESSIONS_ERROR_MESSAGE } from './constants';
import { userDrawerIdSchema, type UserEditFormValues, type UserListParams } from './schemas';
import type {
  BatchCreateRow,
  BatchRechargeBody,
  CreateUserBody,
  RechargeUserBody,
  UpdateUserBody,
  UserListQuery,
} from './types';

/** URL 参数 → 接口查询参数；未设置的筛选（undefined / 空串）不传递给接口 */
export function toUserListQuery(p: UserListParams): UserListQuery {
  const query: UserListQuery = {
    page: String(p.page),
    limit: String(p.pageSize),
    sort: p.sort,
    order: p.order,
  };
  if (p.q) query.search = p.q;
  if (p.role) query.role = p.role;
  if (p.status) query.status = p.status;
  return query;
}

/** 单条充值请求体：备注去掉首尾空白后为空则不带 reason */
export function buildRechargeBody(values: { amount: number; reason?: string }): RechargeUserBody {
  const trimmed = values.reason?.trim() ?? '';
  return trimmed ? { amount: values.amount, reason: trimmed } : { amount: values.amount };
}

/** 批量充值请求体 */
export function buildBatchRechargeBody(
  userIds: number[],
  values: { amount: number; reason?: string }
): BatchRechargeBody {
  const trimmed = values.reason?.trim() ?? '';
  return trimmed ? { userIds, credits: values.amount, reason: trimmed } : { userIds, credits: values.amount };
}

/** 创建用户请求体：邮箱为空时不传 email 字段 */
export function buildCreateUserBody(values: {
  username: string;
  password: string;
  role: 'admin' | 'user';
  email?: string;
  credits?: number;
}): CreateUserBody {
  const body: CreateUserBody = {
    username: values.username.trim(),
    password: values.password,
    role: values.role,
    credits: values.credits ?? 0,
  };
  const email = values.email?.trim() ?? '';
  if (email) body.email = email;
  return body;
}

/** 只返回相对初始值发生变化的字段；email / webhook_url 从有值清空传空串（Z-13） */
export function getChangedFields(initial: UserEditFormValues, current: UserEditFormValues): UpdateUserBody {
  const body: UpdateUserBody = {};
  const nextEmail = current.email.trim();
  const nextWebhook = current.webhook_url.trim();
  if (nextEmail !== initial.email) body.email = nextEmail;
  if (current.role !== initial.role) body.role = current.role;
  if (current.status !== initial.status && current.status !== 'suspended') {
    body.status = current.status;
  }
  if (nextWebhook !== initial.webhook_url) body.webhook_url = nextWebhook;
  if (current.password) body.password = current.password;
  // 云端浏览器开关：布尔字段，变了就带上（UpdateUserBody.allowCloud）
  if (current.allowCloud !== initial.allowCloud) body.allowCloud = current.allowCloud;
  return body;
}

/** 生成批量用户名：<prefix>-01 … <prefix>-NN（两位补零） */
export function buildBatchUsernames(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}-${String(i + 1).padStart(2, '0')}`);
}

/** 批量创建结果单行复制文本：用户名、初始密码、API Key 制表符分隔 */
export function buildBatchCopyLine(row: BatchCreateRow): string {
  return [row.username, row.password ?? '', row.apiKey ?? ''].join('\t');
}

/** 批量创建结果 CSV（不含 BOM，调用方生成 Blob 时前置 BOM） */
export function buildBatchCreateCsv(rows: BatchCreateRow[]): string {
  const escapeCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return ['用户名,初始密码,API Key']
    .concat(
      rows.filter((r) => r.ok).map((r) => [r.username, r.password ?? '', r.apiKey ?? ''].map(escapeCell).join(','))
    )
    .join('\n');
}

/** 用户名汇总：顿号分隔，超过 5 个截断并附「等 N 人」 */
export function formatUserNameSummary(users: { id: number; username: string }[]): string {
  const names = users.map((u) => u.username || `#${u.id}`);
  if (names.length <= 5) return names.join('、');
  return `${names.slice(0, 5).join('、')} 等 ${names.length} 人`;
}

/** 已取回 API Key 隐藏时的掩码：前 4 位 + … + 后 4 位，不足 8 位全部打码 */
export function maskRevealedApiKey(key: string): string {
  if (key.length < 8) return '•'.repeat(Math.max(key.length, 4));
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

/** 解析 URL 中的 user=<id> 参数，非法值（zz / 0 / 负数 / 小数 / 空）返回 null */
export function parseDrawerUserId(raw: string | null): number | null {
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  const parsed = userDrawerIdSchema.safeParse(raw.trim());
  return parsed.success ? parsed.data : null;
}

/** 删除单个用户失败时的错误文案归一化 */
export function formatDeleteUserError(error: unknown): string {
  if (error instanceof ApiError && error.status === 409 && error.message === ACTIVE_SESSIONS_ERROR_CODE) {
    return ACTIVE_SESSIONS_ERROR_MESSAGE;
  }
  return toApiError(undefined, error).message;
}
