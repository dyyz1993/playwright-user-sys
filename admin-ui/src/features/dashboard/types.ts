// 接口类型从 api.ts（本域唯一允许出现 /api/ 路径字面量的文件）中的 OpenAPI schema 派生并转出
export type {
  DashboardMachine,
  DashboardStats,
  MachineHealthCheckResult,
  QuickCreateUserPayload,
  QuickCreateUserResponseData,
  QuickRechargePayload,
  QuickRechargeResponseData,
  RecentSession,
  RechargeUserOption,
} from './api';
