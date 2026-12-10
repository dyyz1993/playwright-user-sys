import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { zodToJsonSchema } from '../utils/json-schema.js';
import { zodToRequestSchema } from '../schemas/route-schema.js';
import { z } from 'zod';
import { errorResponseSchema } from '../schemas/index.js';
import {
  cloudOverviewQueryInputSchema,
  cloudUsageQueryInputSchema,
  cloudPricingKindParamSchema,
  cloudPricingUpdateInputSchema,
  cloudPricingUpdateSchema,
  cloudReconciliationQueryInputSchema,
  cloudReconciliationUpsertInputSchema,
  cloudPricingItemSchema,
  cloudUsageItemSchema,
  cloudReconciliationItemSchema,
  cloudMoneySchema,
} from '../schemas/admin-cloud.schema.js';
import { createAuthenticate } from './admin-api/authenticate.js';
import * as AdminCloudService from '../services/admin-cloud.service.js';
import { OperationLogModel } from '../models/operation-log.model.js';
import { tryCatchWrapper } from '../utils/try-catch-wrapper.js';

/** 管理端「云端浏览器」的四个接口（PR-2b）：总览 / 流水 / 价目 / 对账。管理员鉴权与其它后台接口同一套 */
export default async function adminCloudApiRoutes(fastify: FastifyInstance): Promise<void> {
  const authenticate = createAuthenticate(fastify);

  const errorResponses = {
    400: zodToJsonSchema(errorResponseSchema),
    401: zodToJsonSchema(errorResponseSchema),
    403: zodToJsonSchema(errorResponseSchema),
  };

  /** 改价目 / 录对账的管理员动作进 operation_logs（吞错：审计失败不影响主流程） */
  const writeAudit = async (adminId: number, action: string, details: Record<string, unknown>): Promise<void> => {
    try {
      await OperationLogModel.create({ admin_id: adminId, action, details });
    } catch (err: unknown) {
      fastify.log.warn({ err }, '记录云端浏览器操作日志失败');
    }
  };

  fastify.get(
    '/api/admin/cloud/overview',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(cloudOverviewQueryInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                summary: z.object({
                  sessions: z.number(),
                  totalSeconds: z.number(),
                  estimatedCost: cloudMoneySchema,
                  freeQuotaSeconds: z.number(),
                  chargedCost: cloudMoneySchema,
                  activeSessions: z.number(),
                }),
                daily: z.array(
                  z.object({
                    date: z.string(),
                    sessions: z.number(),
                    seconds: z.number(),
                    estimatedCost: cloudMoneySchema,
                  })
                ),
                byProviderKind: z.array(
                  z.object({
                    providerKind: z.string(),
                    sessions: z.number(),
                    seconds: z.number(),
                    estimatedCost: cloudMoneySchema,
                    freeQuotaSeconds: z.number(),
                    unitPricePerHour: cloudMoneySchema,
                    currency: z.string(),
                    billingIncrementSeconds: z.number(),
                    freeDailySeconds: z.number().nullable(),
                    freeMonthlySeconds: z.number().nullable(),
                    dailyBudgetSeconds: z.number().nullable(),
                    todayBillableSeconds: z.number(),
                  })
                ),
                byAccount: z.array(
                  z.object({
                    userId: z.number(),
                    username: z.string().nullable(),
                    sessions: z.number(),
                    seconds: z.number(),
                    estimatedCost: cloudMoneySchema,
                  })
                ),
                byTier: z.array(
                  z.object({
                    schedulingTier: z.string(),
                    sessions: z.number(),
                    seconds: z.number(),
                    estimatedCost: cloudMoneySchema,
                  })
                ),
                byPlacement: z.array(
                  z.object({
                    placement: z.string(),
                    sessions: z.number(),
                    seconds: z.number(),
                    estimatedCost: cloudMoneySchema,
                  })
                ),
                byEndReason: z.array(
                  z.object({
                    endReason: z.string(),
                    sessions: z.number(),
                  })
                ),
              }),
            })
          ),
          ...errorResponses,
        },
        tags: ['admin', 'cloud'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const query = cloudOverviewQueryInputSchema.parse(request.query);
      const overview = await AdminCloudService.getCloudOverview(
        AdminCloudService.resolveCloudWindow(query.from, query.to)
      );
      return reply.send({ success: true, data: overview });
    })
  );

  fastify.get(
    '/api/admin/cloud/usage',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(cloudUsageQueryInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                items: z.array(cloudUsageItemSchema),
                total: z.number(),
                page: z.number(),
                limit: z.number(),
                totalPages: z.number(),
              }),
            })
          ),
          ...errorResponses,
        },
        tags: ['admin', 'cloud'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const query = cloudUsageQueryInputSchema.parse(request.query);
      const result = await AdminCloudService.listCloudUsage({
        window: AdminCloudService.resolveCloudWindow(query.from, query.to),
        userId: query.userId,
        machineId: query.machineId,
        provider: query.provider,
        providerKind: query.providerKind,
        endReason: query.endReason,
        placement: query.placement,
        page: query.page,
        limit: query.limit,
      });
      return reply.send({ success: true, data: result });
    })
  );

  fastify.get(
    '/api/admin/cloud/pricing',
    {
      onRequest: [authenticate],
      schema: {
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                items: z.array(cloudPricingItemSchema),
              }),
            })
          ),
          ...errorResponses,
        },
        tags: ['admin', 'cloud'],
      },
    },
    tryCatchWrapper(async (_request: FastifyRequest, reply: FastifyReply) => {
      const items = await AdminCloudService.listCloudPricing();
      return reply.send({ success: true, data: { items } });
    })
  );

  fastify.put(
    '/api/admin/cloud/pricing/:kind',
    {
      onRequest: [authenticate],
      schema: {
        params: zodToRequestSchema(cloudPricingKindParamSchema),
        body: zodToRequestSchema(cloudPricingUpdateInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              message: z.string(),
              data: cloudPricingItemSchema,
            })
          ),
          ...errorResponses,
        },
        tags: ['admin', 'cloud'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const adminId = request.user?.id ?? 0;
      const { kind } = cloudPricingKindParamSchema.parse(request.params);
      // 带归一的完整版（缺省字段补默认值）；带 transform 的 schema 不进路由 JSON Schema
      const body = cloudPricingUpdateSchema.parse(request.body);

      const { before, after } = await AdminCloudService.updateCloudPricing(kind, body, adminId);

      // 审计：details 里带改前改后（价目关键数字都要能对出来）
      await writeAudit(adminId, '更新云端浏览器价目', {
        kind,
        before: before
          ? {
              pricePerHour: Number(before.price_per_hour),
              billingIncrementSeconds: before.billing_increment_seconds,
              freeDailySeconds: before.free_daily_seconds,
              freeMonthlySeconds: before.free_monthly_seconds,
              quotaResetHourUtc: before.quota_reset_hour_utc,
              dailyBudgetSeconds: before.daily_budget_seconds,
              notes: before.notes,
            }
          : null,
        after: {
          pricePerHour: Number(after.price_per_hour),
          billingIncrementSeconds: after.billing_increment_seconds,
          freeDailySeconds: after.free_daily_seconds,
          freeMonthlySeconds: after.free_monthly_seconds,
          quotaResetHourUtc: after.quota_reset_hour_utc,
          dailyBudgetSeconds: after.daily_budget_seconds,
          notes: after.notes,
        },
      });

      const items = await AdminCloudService.listCloudPricing();
      const item = items.find((pricing) => pricing.providerKind === kind);
      if (!item) {
        return reply.status(500).send({ success: false, error: '价目更新后读不回来' });
      }

      return reply.send({ success: true, message: '价目已更新', data: item });
    })
  );

  fastify.get(
    '/api/admin/cloud/reconciliation',
    {
      onRequest: [authenticate],
      schema: {
        querystring: zodToRequestSchema(cloudReconciliationQueryInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              data: z.object({
                items: z.array(cloudReconciliationItemSchema),
              }),
            })
          ),
          ...errorResponses,
        },
        tags: ['admin', 'cloud'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const query = cloudReconciliationQueryInputSchema.parse(request.query);
      const items = await AdminCloudService.listCloudReconciliation(query.period);
      return reply.send({ success: true, data: { items } });
    })
  );

  fastify.post(
    '/api/admin/cloud/reconciliation',
    {
      onRequest: [authenticate],
      schema: {
        body: zodToRequestSchema(cloudReconciliationUpsertInputSchema),
        response: {
          200: zodToJsonSchema(
            z.object({
              success: z.boolean(),
              message: z.string(),
              data: cloudReconciliationItemSchema,
            })
          ),
          ...errorResponses,
        },
        tags: ['admin', 'cloud'],
      },
    },
    tryCatchWrapper(async (request: FastifyRequest, reply: FastifyReply) => {
      const adminId = request.user?.id ?? 0;
      const body = cloudReconciliationUpsertInputSchema.parse(request.body);

      const { after } = await AdminCloudService.upsertCloudReconciliation({
        period: body.period,
        providerKind: body.providerKind,
        reportedSeconds: body.reportedSeconds ?? null,
        reportedCost: body.reportedCost ?? null,
        note: body.note ?? null,
        adminId,
      });

      // 审计：录入 / 更新都能从 details 里看出厂商数字与系统算出的数字
      await writeAudit(adminId, '录入云端浏览器对账', {
        period: body.period,
        providerKind: body.providerKind,
        reportedSeconds: body.reportedSeconds ?? null,
        reportedCost: body.reportedCost ?? null,
        ourSeconds: Number(after.our_seconds),
        ourCost: Number(after.our_cost),
      });

      const items = await AdminCloudService.listCloudReconciliation(body.period);
      const item = items.find((row) => row.period === body.period && row.providerKind === body.providerKind);
      if (!item) {
        return reply.status(500).send({ success: false, error: '对账记录写入后读不回来' });
      }

      return reply.send({ success: true, message: '对账记录已保存', data: item });
    })
  );
}
