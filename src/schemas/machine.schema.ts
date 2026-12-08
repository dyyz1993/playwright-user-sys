import { z } from 'zod';
import { successResponseSchema, timestampSchema } from './common.schema.js';
import { sessionListItemSchema } from './session.schema.js';

// 机器基本信息模式
export const machineBaseSchema = z.object({
  id: z.string(),
  hostname: z.string(),
  ip: z.string(),
});

// 机器详细信息模式
export const machineDetailSchema = machineBaseSchema.extend({
  cpuUsage: z.number(),
  memoryUsage: z.number(),
  diskUsage: z.number(),
  instanceCount: z.number(),
  maxInstances: z.number(),
  status: z.string(),
  lastSeen: timestampSchema,
});

// 注册机器请求模式
export const registerMachineRequestSchema = z.object({
  id: z.string().min(1),
  hostname: z.string().min(1),
  ip: z.string().ip(),
  max_instances: z.number().int().positive().optional(),
});

// 注册机器响应模式
export const registerMachineResponseSchema = successResponseSchema(machineDetailSchema);

// 更新机器状态请求模式
// 注意: API 层统一使用 camelCase，Model 层负责转换为 snake_case
export const updateMachineStatusRequestSchema = z.object({
  cpuUsage: z.number().min(0).max(100),
  memoryUsage: z.number().min(0).max(100),
  diskUsage: z.number().min(0).max(100),
  instanceCount: z.number().int().min(0).optional(),
  maxInstances: z.number().int().positive().optional(),
  status: z.enum(['online', 'offline', 'busy']).optional(),
});

// 更新机器状态响应模式
export const updateMachineStatusResponseSchema = successResponseSchema(machineDetailSchema);

// 机器详情响应模式
export const machineDetailResponseSchema = successResponseSchema(machineDetailSchema);

// 机器会话列表响应模式
export const machineSessiosnResponseSchema = successResponseSchema(z.array(sessionListItemSchema));

// 标记机器离线响应模式
export const markMachineOfflineResponseSchema = successResponseSchema(
  z.object({
    id: z.string(),
    status: z.string(),
  })
);

// 获取所有机器响应模式 (分页格式)
export const getAllMachinesResponseSchema = successResponseSchema(
  z.object({
    items: z.array(machineDetailSchema),
    total: z.number(),
    page: z.number(),
    limit: z.number(),
    totalPages: z.number(),
  })
);

// 获取机器详情响应模式
export const getMachineByIdResponseSchema = successResponseSchema(machineDetailSchema);

// 获取机器会话响应模式
export const getMachineSessionsResponseSchema = successResponseSchema(z.array(sessionListItemSchema));

export type MachineBase = z.infer<typeof machineBaseSchema>;
export type MachineDetail = z.infer<typeof machineDetailSchema>;
export type RegisterMachineRequest = z.infer<typeof registerMachineRequestSchema>;
export type UpdateMachineStatusRequest = z.infer<typeof updateMachineStatusRequestSchema>;

export const batchOperationRequestSchema = z.object({
  machineIds: z.array(z.string().min(1)).min(1),
});

export const updateMachineInputSchema = z.object({
  hostname: z.string().min(1).optional(),
  ip: z.string().optional(),
  grpcPort: z.number().optional(),
  proxyPort: z.number().optional(),
  cpuUsage: z.number().min(0).max(100).optional(),
  memoryUsage: z.number().min(0).max(100).optional(),
  diskUsage: z.number().min(0).max(100).optional(),
  instanceCount: z.number().int().min(0).optional(),
  maxInstances: z.number().int().positive().optional(),
  status: z.enum(['online', 'offline', 'busy']).optional(),
  lastSeen: z.date().optional(),
});

// POST /api/machines/cleanup 的请求体：清理多少天没活动的离线机器
export const cleanupMachinesRequestSchema = z.object({
  daysThreshold: z
    .number()
    .int()
    .min(1, 'daysThreshold 必须在 1-365 之间')
    .max(365, 'daysThreshold 必须在 1-365 之间')
    .default(30),
});

// DELETE /api/machines/:id 的请求体：接口不读任何字段，但以前声明的是"任意对象"，保持放行
export const deleteMachineRequestSchema = z.object({}).passthrough();

// GET /api/machines/:id/sessions 的查询参数（路由用）：查询串里都是字符串，越界 / 取值由完整版报 400
export const machineSessionsQueryInputSchema = z.object({
  status: z.string().optional(),
  limit: z.string().optional(),
});

// GET /api/machines/:id/sessions 的查询参数：status 只认 active（= created + connected）；limit 1..100，页面用 50
export const machineSessionsQuerySchema = z.object({
  status: z
    .enum(['active'], { errorMap: () => ({ message: 'status 只支持 active' }) })
    .optional(),
  limit: z
    .coerce
    .number({ invalid_type_error: 'limit 必须是整数' })
    .int('limit 必须是整数')
    .min(1, 'limit 必须在 1-100 之间')
    .max(100, 'limit 必须在 1-100 之间')
    .optional(),
});

export type CleanupMachinesRequest = z.infer<typeof cleanupMachinesRequestSchema>;
