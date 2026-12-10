import { z } from 'zod';

const PORT_MSG = '端口必须是 1–65535 的整数';
const MAX_MSG = '最大实例数必须是 1–1000 的整数';
const IPV4_REGEX = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;

export const machineListParamsSchema = z.object({
  status: z.enum(['online', 'offline', 'busy']).optional().catch(undefined),
  q: z.string().trim().min(1).max(100).optional().catch(undefined),
  sort: z.enum(['hostname', 'instanceCount', 'lastSeen']).catch('hostname'),
  order: z.enum(['asc', 'desc']).catch('asc'),
});

export type MachineListParams = z.infer<typeof machineListParamsSchema>;

// 端口留空时 react-hook-form（valueAsNumber）给出 NaN，先归一成 undefined，表示「不设置 / 不修改」
const optionalPort = z.preprocess(
  (v) => (Number.isNaN(v) || v === '' ? undefined : v),
  z.number({ invalid_type_error: PORT_MSG }).int(PORT_MSG).min(1, PORT_MSG).max(65535, PORT_MSG).optional()
);

export const machineFormSchema = z.object({
  hostname: z.string().trim().min(1, '请输入主机名').max(253, '主机名不能超过 253 个字符'),
  ip: z.string().trim().min(1, '请输入 IP 地址').regex(IPV4_REGEX, '请输入有效的 IPv4 地址'),
  grpcPort: optionalPort,
  proxyPort: optionalPort,
  maxInstances: z.number({ invalid_type_error: MAX_MSG }).int(MAX_MSG).min(1, MAX_MSG).max(1000, MAX_MSG),
  // 调度档位：主力 / 扩容 / 兜底（云端网关默认兜底；机器类型由机器端自报，表单不改）
  schedulingTier: z.enum(['primary', 'overflow', 'fallback']),
});

export type MachineFormInput = z.input<typeof machineFormSchema>;
export type MachineFormValues = z.infer<typeof machineFormSchema>;
