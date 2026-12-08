export type {
  BatchDeleteBody,
  BatchDeleteData,
  BatchRechargeBody,
  BatchRechargeData,
  CreateUserBody,
  CreateUserResponse,
  RechargeUserBody,
  RechargeUserResponse,
  ResetApiKeyResponse,
  UpdateUserBody,
  UpdateUserResponse,
  UserDetail,
  UserListData,
  UserListItem,
  UserListQuery,
  UserLogItem,
  UserLogsData,
  UserSessionItem,
  UserSessionsData,
  UserSessionStats,
} from './api';

export type UserTarget = {
  id: number;
  username: string;
  credits?: number;
};

export type BatchCreateRow = {
  username: string;
  ok: boolean;
  password?: string;
  apiKey?: string;
  error?: string;
};

export type BatchCreateResultSummary = {
  rows: BatchCreateRow[];
  rateLimited: boolean;
  stopped: boolean;
};
