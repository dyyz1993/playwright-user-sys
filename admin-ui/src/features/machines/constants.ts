import { machineStatusView } from '@/lib/status-labels';
import type { MachineListParams } from './schemas';

export const HIGH_USAGE_THRESHOLD = 80;
export const CRITICAL_USAGE_THRESHOLD = 90;
export const INSTANCE_USAGE_WARNING_THRESHOLD = 90;
export const MAX_BATCH_MACHINES = 100;
export const MAX_MACHINE_INSTANCES = 1000;
export const DEFAULT_MAX_INSTANCES = 10;
export const MACHINE_SESSIONS_LIMIT = 50;

export const MACHINE_STATUS_OPTIONS: { value: MachineListParams['status']; label: string }[] = [
  { value: undefined, label: '全部状态' },
  { value: 'online', label: machineStatusView('online').label },
  { value: 'offline', label: machineStatusView('offline').label },
  { value: 'busy', label: machineStatusView('busy').label },
];
