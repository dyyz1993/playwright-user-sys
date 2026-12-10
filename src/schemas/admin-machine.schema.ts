import { z } from 'zod';
import { enumOf, MAX_BATCH_SIZE } from './admin.schema.js';

/** 单台机器允许配置的最大浏览器实例数（新加的上限，取明显够用的宽值） */
export const MAX_MACHINE_INSTANCES = 1000;

/** 调度档位（云端浏览器池化调度）：主力 / 扩容 / 兜底，文案给管理员的 400 提示用 */
export const SCHEDULING_TIER_VALUES = ['primary', 'overflow', 'fallback'] as const;
export const schedulingTierSchema = enumOf(
  SCHEDULING_TIER_VALUES,
  '无效的调度档位（可选: primary / overflow / fallback）'
);

// IPv4 点分十进制（每段 0-255），替换路由里手写的正则
const IPV4_REGEX = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;

/**
 * 机器 / 会话 ID：uuid 或注册时自定义的 MACHINE_ID。
 * 只允许字母、数字和 - _ . : @，长度 1..128，防止把任意字符串带进查询和日志
 */
export const safeIdSchema = z
  .string()
  .min(1, 'ID 不能为空')
  .max(128, 'ID 长度不能超过 128')
  .regex(/^[A-Za-z0-9_.:@-]+$/, 'ID 只能包含字母、数字和 - _ . : @');

function portSchema(message: string) {
  return z
    .number({ invalid_type_error: message, required_error: message })
    .int(message)
    .min(1, message)
    .max(65535, message);
}

function hostnameSchema(emptyMessage: string) {
  return z
    .string({ invalid_type_error: emptyMessage, required_error: emptyMessage })
    .min(1, emptyMessage)
    .max(253, '主机名不能超过 253 个字符');
}

/** IPv4 字符串（更新机器配置用） */
export const ipv4Schema = z.string().min(1, 'IP 地址不能为空').regex(IPV4_REGEX, '无效的 IP 地址格式');

// 添加机器请求模式（路由用：只管形状和类型，越界由 handler 里的完整版报出具体文案）
export const addMachineInputSchema = z.object({
  hostname: z.string(),
  ip: z.string(),
  grpcPort: z.number().optional(),
  proxyPort: z.number().optional(),
  maxInstances: z.number().optional(),
  // 新增机器时的初始档位（机器端注册不会覆盖管理员设置的档位）；不传走列默认 primary
  schedulingTier: schedulingTierSchema.optional(),
});

// 添加机器请求模式
export const addMachineBodySchema = addMachineInputSchema.extend({
  hostname: hostnameSchema('主机名和IP地址不能为空'),
  ip: z
    .string({ required_error: '主机名和IP地址不能为空' })
    .min(1, '主机名和IP地址不能为空')
    .regex(IPV4_REGEX, '无效的IP地址格式'),
  grpcPort: portSchema('gRPC端口必须在1-65535之间').optional(),
  proxyPort: portSchema('代理端口必须在1-65535之间').optional(),
  maxInstances: z
    .number({ invalid_type_error: '最大实例数必须是整数', required_error: '最大实例数必须是整数' })
    .int('最大实例数必须是整数')
    .min(1, '最大实例数必须在1-1000之间')
    .max(MAX_MACHINE_INSTANCES, '最大实例数必须在1-1000之间')
    // 页面不填时按 10 处理，和原来路由 schema 里的 default 一致
    .default(10),
  schedulingTier: schedulingTierSchema.optional(),
});

// 更新机器配置请求模式（路由用）。backendType 不在这里：机器类型由机器端注册自报，管理员不可改
export const updateMachineInputSchema = addMachineInputSchema.partial().extend({
  schedulingTier: schedulingTierSchema.optional(),
});

// 更新机器配置请求模式。文案沿用 admin-machine-api 路由原来的 400 文案
export const updateMachineBodySchema = updateMachineInputSchema.extend({
  hostname: hostnameSchema('主机名不能为空').optional(),
  ip: ipv4Schema.optional(),
  grpcPort: portSchema('gRPC 端口必须在 1-65535 之间').optional(),
  proxyPort: portSchema('代理端口必须在 1-65535 之间').optional(),
  maxInstances: z
    .number({ invalid_type_error: '最大实例数必须是整数' })
    .int('最大实例数必须是整数')
    .min(1, '最大实例数必须在 1-1000 之间')
    .max(MAX_MACHINE_INSTANCES, '最大实例数必须在 1-1000 之间')
    .optional(),
});

/** 机器 ID 列表：非空、元素为安全字符的 ID，1..MAX_BATCH_SIZE 个 */
export const machineIdListSchema = (emptyMessage: string) =>
  z.array(safeIdSchema).min(1, emptyMessage).max(MAX_BATCH_SIZE, `一次最多操作 ${MAX_BATCH_SIZE} 台机器`);

// 批量重启 / 批量健康检查请求模式（路由用）
export const machineIdListInputSchema = z.object({
  machineIds: z.array(z.string()),
});

// 批量重启请求模式
export const batchRestartBodySchema = z.object({
  machineIds: machineIdListSchema('请提供要重启的机器 ID 列表'),
});

// 批量健康检查请求模式
export const batchHealthCheckBodySchema = z.object({
  machineIds: machineIdListSchema('请提供要检查的机器 ID 列表'),
});

export type AddMachineBody = z.infer<typeof addMachineBodySchema>;
export type UpdateMachineBody = z.infer<typeof updateMachineBodySchema>;
