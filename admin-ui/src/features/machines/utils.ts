import {
  CRITICAL_USAGE_THRESHOLD,
  HIGH_USAGE_THRESHOLD,
  INSTANCE_USAGE_WARNING_THRESHOLD,
  MAX_BATCH_MACHINES,
} from './constants';
import type { MachineFormValues, MachineListParams } from './schemas';
import type {
  CreateMachineBody,
  MachineDetail,
  MachineEditable,
  MachineItem,
  MachineListQuery,
  MachineSessionItem,
} from './types';

export function toMachineListQuery(params: MachineListParams): MachineListQuery {
  const query: MachineListQuery = {};
  if (params.status) query.status = params.status;
  if (params.q) query.search = params.q;
  return query;
}

export function sortMachines(
  items: MachineItem[],
  sort: MachineListParams['sort'],
  order: MachineListParams['order']
): MachineItem[] {
  const factor = order === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    if (sort === 'hostname') {
      return a.hostname.localeCompare(b.hostname, 'zh-CN', { numeric: true }) * factor;
    }
    if (sort === 'instanceCount') {
      const diff = a.instanceCount - b.instanceCount;
      if (diff !== 0) return diff * factor;
      return a.hostname.localeCompare(b.hostname, 'zh-CN', { numeric: true });
    }
    const ta = a.lastSeen ? Date.parse(a.lastSeen) : Number.NaN;
    const tb = b.lastSeen ? Date.parse(b.lastSeen) : Number.NaN;
    const validA = Number.isFinite(ta);
    const validB = Number.isFinite(tb);
    // lastSeen 为空的永远排在最后，不受升序/降序影响
    if (!validA && !validB) return a.hostname.localeCompare(b.hostname, 'zh-CN', { numeric: true });
    if (!validA) return 1;
    if (!validB) return -1;
    if (ta !== tb) return (ta - tb) * factor;
    return a.hostname.localeCompare(b.hostname, 'zh-CN', { numeric: true });
  });
}

export function usagePercent(used: number, max: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / max) * 100)));
}

export function isHighUsage(percent: number): boolean {
  return Number.isFinite(percent) && percent >= HIGH_USAGE_THRESHOLD;
}

export function isCriticalUsage(percent: number): boolean {
  return Number.isFinite(percent) && percent >= CRITICAL_USAGE_THRESHOLD;
}

export function isInstanceUsageWarning(used: number, max: number): boolean {
  return max > 0 && usagePercent(used, max) >= INSTANCE_USAGE_WARNING_THRESHOLD;
}

export function canRestartMachine(status: string): boolean {
  return status === 'online' || status === 'busy';
}

export function toMachineFormValues(machine: MachineEditable): MachineFormValues {
  return {
    hostname: machine.hostname,
    ip: machine.ip,
    grpcPort: machine.grpcPort ?? undefined,
    proxyPort: machine.proxyPort ?? undefined,
    maxInstances: machine.maxInstances,
    schedulingTier: machine.schedulingTier,
  };
}

export function toMachineBody(values: MachineFormValues): CreateMachineBody {
  const body: CreateMachineBody = {
    hostname: values.hostname,
    ip: values.ip,
    maxInstances: values.maxInstances,
    schedulingTier: values.schedulingTier,
  };
  if (values.grpcPort !== undefined) body.grpcPort = values.grpcPort;
  if (values.proxyPort !== undefined) body.proxyPort = values.proxyPort;
  return body;
}

export function sortMachineSessions(items: MachineSessionItem[]): MachineSessionItem[] {
  return [...items].sort((a, b) => {
    const ta = Date.parse(a.created_at);
    const tb = Date.parse(b.created_at);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return b.id.localeCompare(a.id);
  });
}

export function hostnameOf(items: Pick<MachineItem, 'id' | 'hostname'>[], machineId: string): string {
  return items.find((item) => item.id === machineId)?.hostname ?? machineId;
}

export type BatchAvailability = {
  totalCount: number;
  onlineCount: number;
  overLimit: boolean;
  canRestart: boolean;
  canHealthCheck: boolean;
  restartDisabledReason: string | null;
  healthDisabledReason: string | null;
};

export function getBatchAvailability(machines: Pick<MachineItem, 'status'>[]): BatchAvailability {
  const totalCount = machines.length;
  const onlineCount = machines.filter((m) => canRestartMachine(m.status)).length;
  const overLimit = totalCount > MAX_BATCH_MACHINES;
  const limitMsg = `一次最多操作 ${MAX_BATCH_MACHINES} 台机器，请减少选择`;

  if (overLimit) {
    return {
      totalCount,
      onlineCount,
      overLimit: true,
      canRestart: false,
      canHealthCheck: false,
      restartDisabledReason: limitMsg,
      healthDisabledReason: limitMsg,
    };
  }

  return {
    totalCount,
    onlineCount,
    overLimit: false,
    canRestart: onlineCount > 0,
    canHealthCheck: totalCount > 0,
    restartDisabledReason: onlineCount === 0 ? '所选机器都不在线' : null,
    healthDisabledReason: null,
  };
}

export function toMachineDetailPlaceholder(item: MachineItem): MachineDetail {
  return {
    id: item.id,
    hostname: item.hostname,
    ip: item.ip,
    grpcPort: item.grpcPort ?? undefined,
    proxyPort: item.proxyPort ?? undefined,
    cpuUsage: item.cpuUsage,
    memoryUsage: item.memoryUsage,
    diskUsage: item.diskUsage,
    instanceCount: item.instanceCount,
    maxInstances: item.maxInstances,
    status: item.status,
    backendType: item.backendType,
    schedulingTier: item.schedulingTier,
    remoteProviders: item.remoteProviders,
    lastSeen: item.lastSeen ?? '',
    activeSessions: item.activeSessions,
    healthStatus: item.healthStatus ?? 'unknown',
  };
}
