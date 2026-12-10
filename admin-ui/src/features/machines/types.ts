import type {
  BatchHealthCheckResponse,
  BatchHealthCheckResult,
  BatchRestartResponse,
  BatchRestartResult,
  CreateMachineBody,
  CreateMachineResponse,
  HealthCheckResponse,
  HealthCheckResult,
  MachineDetail,
  MachineDetailResponse,
  MachineItem,
  MachineListData,
  MachineListQuery,
  MachineListResponse,
  MachineSessionItem,
  MachineSessionsResponse,
  UpdateMachineBody,
  UpdateMachineResponse,
} from './api';
import type { MachineFormValues, MachineListParams } from './schemas';

export type MachineAction = 'restart' | 'offline' | 'delete';

export type MachineEditable = Pick<
  MachineItem,
  'id' | 'hostname' | 'ip' | 'maxInstances' | 'backendType' | 'schedulingTier'
> & {
  grpcPort?: number | null;
  proxyPort?: number | null;
};

export type MachineActionTarget = Pick<MachineItem, 'id' | 'hostname' | 'instanceCount'> & {
  status: string;
};

export type {
  BatchHealthCheckResponse,
  BatchHealthCheckResult,
  BatchRestartResponse,
  BatchRestartResult,
  CreateMachineBody,
  CreateMachineResponse,
  HealthCheckResponse,
  HealthCheckResult,
  MachineDetail,
  MachineDetailResponse,
  MachineFormValues,
  MachineItem,
  MachineListData,
  MachineListParams,
  MachineListQuery,
  MachineListResponse,
  MachineSessionItem,
  MachineSessionsResponse,
  UpdateMachineBody,
  UpdateMachineResponse,
};
