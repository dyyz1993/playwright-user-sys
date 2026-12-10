import { z } from 'zod';
import { UserRole } from '@shared/types/index.js';
import { paginatedResponseSchema, successResponseSchema, timestampSchema } from './common.schema.js';
import { enumOf } from './admin.schema.js';
import { dateStringSchema } from './admin-api.schema.js';

/** 登录请求：约束与 adminLoginRequestSchema 对齐（用户名 1–50、密码非空），文案换成中文 */
export const consoleLoginBodySchema = z.object({
  username: z.string().min(1, '请输入用户名').max(50),
  password: z.string().min(1, '请输入密码'),
});

/** 登录成功后回给页面的用户字段：只有这三个，绝不带 token / api_key */
export const consoleUserSchema = z.object({
  id: z.number(),
  username: z.string(),
  role: z.enum([UserRole.ADMIN, UserRole.USER]),
});

export const consoleLoginResponseSchema = successResponseSchema(z.object({ user: consoleUserSchema }));

export const consoleLogoutResponseSchema = successResponseSchema(z.null());

/** GET /api/config 的运行时配置：只暴露端口与开关，绝不带密钥、内网地址或整个 env 对象 */
export const consoleConfigSchema = z.object({
  managerUrl: z.string().nullable(),
  grpcPort: z.number(),
  proxyPort: z.number(),
  demo: z.object({ enabled: z.boolean(), idleTimeoutSeconds: z.number() }),
  limits: z.object({
    maxUploadBytes: z.number(),
    maxRechargeAmount: z.number(),
    maxBatchUsers: z.number(),
    maxSessionBatch: z.number(),
  }),
});

export const consoleConfigResponseSchema = successResponseSchema(consoleConfigSchema);

// ---------- 机器列表（GET /api/admin/machines） ----------

/** 机器数量少，不分页：status 与 search 两个可选筛选，search 匹配主机名 / IP、不区分大小写 */
export const machineListQueryInputSchema = z.object({
  status: z.string().optional(),
  search: z.string().optional(),
});

/** 空串表示「全部」（页面下拉框的缺省项），路由层归一成 undefined */
const MACHINE_LIST_STATUSES = ['', 'online', 'offline', 'busy'] as const;

export const machineListQuerySchema = z.object({
  status: enumOf(MACHINE_LIST_STATUSES, '无效的机器状态').optional(),
  search: z.string().trim().max(100, '搜索词不能超过 100 个字符').optional(),
});

/**
 * 列表项与 GET /api/admin/machines/{id} 的详情用同一个数据源，字段口径完全一致；
 * 差别只有两处：列表的 status 按「在线且实例满 → busy」推导，healthStatus 可为 null（数据不足时不猜测）。
 */
export const machineItemSchema = z.object({
  id: z.string(),
  hostname: z.string(),
  ip: z.string(),
  grpcPort: z.number().nullable(),
  proxyPort: z.number().nullable(),
  cpuUsage: z.number(),
  memoryUsage: z.number(),
  diskUsage: z.number(),
  instanceCount: z.number(),
  maxInstances: z.number(),
  status: z.enum(['online', 'offline', 'busy']),
  // 机器类型与 provider 列表由机器端注册自报；档位管理员可在机器表单里改
  backendType: z.enum(['local', 'remote']),
  schedulingTier: z.enum(['primary', 'overflow', 'fallback']),
  remoteProviders: z
    .array(
      z.object({
        name: z.string(),
        kind: z.string(),
        maxConcurrent: z.number(),
      })
    )
    .nullable(),
  lastSeen: z.string().nullable(),
  activeSessions: z.number(),
  healthStatus: z.enum(['healthy', 'warning', 'offline', 'unknown']).nullable(),
});

export const machineListResponseSchema = successResponseSchema(
  z.object({ items: z.array(machineItemSchema), total: z.number() })
);

// ---------- 单条结束会话（POST /api/admin/sessions/:id/release） ----------

export const consoleSessionReleaseResponseSchema = successResponseSchema(
  z.object({
    id: z.string(),
    status: z.string(),
    end_time: timestampSchema.nullable(),
  })
);

// ---------- 积分明细与「我的」（B-02） ----------

/** GET /api/admin/credits/history 查询参数（路由用：不复用 schema 实例以避免生成失效 $ref） */
export const creditHistoryQueryInputSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  userId: z.coerce.number().int().positive().optional(),
  action: z.string().max(32).optional(),
  dateRange: z.enum(['all', 'today', 'yesterday', 'week', 'month']).optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  sort: z.literal('created_at').optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
});

/** GET /api/admin/credits/history 查询参数（handler parse 用：校验日期格式） */
export const creditHistoryQuerySchema = creditHistoryQueryInputSchema.extend({
  startDate: dateStringSchema.optional(),
  endDate: dateStringSchema.optional(),
});

export const creditHistoryItemSchema = z.object({
  id: z.number(),
  user_id: z.number(),
  username: z.string().nullable(),
  action: z.string(),
  amount: z.number(),
  balance_after: z.number(),
  description: z.string().nullable(),
  created_at: z.string(),
});

export const creditHistoryResponseSchema = paginatedResponseSchema(creditHistoryItemSchema);

/** GET /api/users/me/credits 查询参数 */
export const myCreditsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(5),
});

export const myCreditHistoryItemSchema = creditHistoryItemSchema.omit({ username: true });

export const myCreditsResponseSchema = successResponseSchema(
  z.object({
    items: z.array(myCreditHistoryItemSchema),
  })
);

/** GET /api/users/me/stats 响应 */
export const myStatsSchema = z.object({
  total_sessions: z.number(),
  total_duration: z.number(),
  total_credits_used: z.number(),
});

export const myStatsResponseSchema = successResponseSchema(myStatsSchema);

/** GET /api/users/me/api-key 响应 */
export const myApiKeyResponseSchema = successResponseSchema(
  z.object({
    api_key: z.string().nullable(),
  })
);

export type CreditHistoryQuery = z.infer<typeof creditHistoryQuerySchema>;
export type MyCreditsQuery = z.infer<typeof myCreditsQuerySchema>;
