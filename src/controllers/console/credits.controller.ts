import { CreditHistoryModel, type CreditHistoryFilter } from '../../models/credit-history.model.js';
import { SessionModel } from '../../models/session/index.js';
import * as UserService from '../../services/user.service.js';
import type { CreditHistoryQuery } from '../../schemas/console.schema.js';

function toIsoString(value: Date | string | number): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

/** 把历史旧值 add 统一映射成 recharge（05 §4.3） */
function normalizeCreditAction(action: string): string {
  return action === 'add' ? 'recharge' : action;
}

/** 按服务器时区将 dateRange / startDate / endDate 换算为查询区间；显式起止日期覆盖 dateRange */
function buildDateFilters(query: { dateRange?: string; startDate?: string; endDate?: string }): {
  startDate?: Date;
  endDate?: Date;
} {
  const filters: { startDate?: Date; endDate?: Date } = {};

  if (!query.startDate && !query.endDate && query.dateRange && query.dateRange !== 'all') {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    if (query.dateRange === 'today') {
      filters.startDate = today;
    } else if (query.dateRange === 'yesterday') {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      filters.startDate = yesterday;
      filters.endDate = yesterday;
    } else if (query.dateRange === 'week') {
      const startOfWeek = new Date(today);
      startOfWeek.setDate(today.getDate() - today.getDay());
      filters.startDate = startOfWeek;
    } else if (query.dateRange === 'month') {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      filters.startDate = startOfMonth;
    }
  }

  if (query.startDate) {
    filters.startDate = new Date(query.startDate);
  }
  if (query.endDate) {
    filters.endDate = new Date(query.endDate);
  }

  return filters;
}

/** GET /api/admin/credits/history：管理员查看全员积分流水（分页 + 多条件筛选 + 排序） */
export async function getAdminCreditHistory(query: CreditHistoryQuery) {
  const { page, limit, order } = query;
  const offset = (page - 1) * limit;

  const dateFilters = buildDateFilters(query);
  const filters: CreditHistoryFilter = {
    ...(query.userId !== undefined ? { userId: query.userId } : {}),
    ...(query.action ? { action: query.action } : {}),
    ...dateFilters,
  };

  const [rows, total] = await Promise.all([
    CreditHistoryModel.findFiltered({ limit, offset, order, filters }),
    CreditHistoryModel.countFiltered(filters),
  ]);

  const items = rows.map((row) => ({
    id: Number(row.id),
    user_id: Number(row.user_id),
    username: row.username ?? null,
    action: normalizeCreditAction(row.action),
    amount: Number(row.amount),
    balance_after: Number(row.balance_after),
    description: row.description ?? null,
    created_at: toIsoString(row.created_at),
  }));

  return {
    items,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

/** GET /api/users/me/credits：当前用户自己的积分流水（最近在前） */
export async function getMyCredits(userId: number, limit: number) {
  const rows = await CreditHistoryModel.findFiltered({
    limit,
    offset: 0,
    order: 'desc',
    filters: { userId },
  });

  const items = rows.map((row) => ({
    id: Number(row.id),
    user_id: Number(row.user_id),
    action: normalizeCreditAction(row.action),
    amount: Number(row.amount),
    balance_after: Number(row.balance_after),
    description: row.description ?? null,
    created_at: toIsoString(row.created_at),
  }));

  return { items };
}

/** GET /api/users/me/stats：当前用户自己的会话统计（复用 SessionModel.getUserSessionStats） */
export async function getMyStats(userId: number) {
  return SessionModel.getUserSessionStats(userId);
}

/** GET /api/users/me/api-key：按需读取当前用户自己的 API Key */
export async function getMyApiKey(userId: number): Promise<{ api_key: string | null } | null> {
  const user = await UserService.getUserById(userId);
  if (!user) return null;
  return { api_key: user.api_key ?? null };
}
