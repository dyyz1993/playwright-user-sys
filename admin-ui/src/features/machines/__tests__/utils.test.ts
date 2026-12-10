import { describe, expect, it } from 'vitest';
import type { MachineItem, MachineSessionItem } from '../types';
import {
  canRestartMachine,
  getBatchAvailability,
  hostnameOf,
  isCriticalUsage,
  isHighUsage,
  sortMachines,
  sortMachineSessions,
  toMachineBody,
  toMachineFormValues,
  toMachineListQuery,
  usagePercent,
} from '../utils';

function makeMachine(overrides: Partial<MachineItem> = {}): MachineItem {
  return {
    id: 'machine-1',
    hostname: 'node-1',
    ip: '192.0.2.10',
    grpcPort: 50051,
    proxyPort: 3000,
    cpuUsage: 30,
    memoryUsage: 40,
    diskUsage: 20,
    instanceCount: 2,
    maxInstances: 10,
    status: 'online',
    lastSeen: '2026-12-07T10:00:00.000Z',
    activeSessions: 2,
    healthStatus: 'healthy',
    backendType: 'local' as const,
    schedulingTier: 'primary' as const,
    remoteProviders: null,
    ...overrides,
  };
}

function makeSession(overrides: Partial<MachineSessionItem> = {}): MachineSessionItem {
  return {
    id: 'sess-1',
    status: 'connected',
    machine_id: 'machine-1',
    port: 9222,
    start_time: '2026-12-07T10:00:00.000Z',
    end_time: null,
    disconnected_at: null,
    duration: 120,
    credits_used: 5,
    screenshot_url: null,
    last_activity: '2026-12-07T10:02:00.000Z',
    error_message: null,
    created_at: '2026-12-07T10:00:00.000Z',
    updated_at: '2026-12-07T10:02:00.000Z',
    user_id: 42,
    ...overrides,
  };
}

describe('toMachineListQuery', () => {
  it('omits undefined fields and maps q to search', () => {
    expect(toMachineListQuery({ status: undefined, q: undefined, sort: 'hostname', order: 'asc' })).toEqual({});
    expect(toMachineListQuery({ status: 'offline', q: '192.0.2', sort: 'lastSeen', order: 'desc' })).toEqual({
      status: 'offline',
      search: '192.0.2',
    });
  });
});

describe('toMachineFormValues & toMachineBody (AC-machines-46)', () => {
  it('converts null ports to undefined and preserves maxInstances', () => {
    const machineNullPorts = makeMachine({
      hostname: 'node-null',
      ip: '192.0.2.60',
      grpcPort: null,
      proxyPort: null,
      maxInstances: 25,
    });
    expect(toMachineFormValues(machineNullPorts)).toEqual({
      hostname: 'node-null',
      ip: '192.0.2.60',
      grpcPort: undefined,
      proxyPort: undefined,
      maxInstances: 25,
      schedulingTier: 'primary',
    });

    const machineWithPorts = makeMachine({ grpcPort: 50051, proxyPort: 3000, maxInstances: 25 });
    expect(toMachineFormValues(machineWithPorts)).toEqual({
      hostname: 'node-1',
      ip: '192.0.2.10',
      grpcPort: 50051,
      proxyPort: 3000,
      maxInstances: 25,
      schedulingTier: 'primary',
    });
  });

  it('omits empty port keys and never produces null in request body', () => {
    const bodyWithPorts = toMachineBody({
      hostname: 'node-1',
      ip: '192.0.2.10',
      grpcPort: 50051,
      proxyPort: 3000,
      maxInstances: 25,
      schedulingTier: 'primary',
    });
    expect(bodyWithPorts).toEqual({
      hostname: 'node-1',
      ip: '192.0.2.10',
      grpcPort: 50051,
      proxyPort: 3000,
      maxInstances: 25,
      schedulingTier: 'primary',
    });

    const bodyWithoutPorts = toMachineBody({
      hostname: 'node-2',
      ip: '192.0.2.11',
      grpcPort: undefined,
      proxyPort: undefined,
      maxInstances: 15,
      schedulingTier: 'primary',
    });
    expect(bodyWithoutPorts).toEqual({
      hostname: 'node-2',
      ip: '192.0.2.11',
      maxInstances: 15,
      schedulingTier: 'primary',
    });
    expect('grpcPort' in bodyWithoutPorts).toBe(false);
    expect('proxyPort' in bodyWithoutPorts).toBe(false);
    expect(Object.values(bodyWithoutPorts)).not.toContain(null);
  });
});

describe('sortMachines, usage helpers, sessions sort, hostnameOf (AC-machines-47)', () => {
  it('sorts machines by hostname, instanceCount, and lastSeen with nulls always last', () => {
    const a = makeMachine({ id: 'a', hostname: '节点-2', instanceCount: 3, lastSeen: '2026-12-07T10:00:00.000Z' });
    const b = makeMachine({ id: 'b', hostname: '节点-10', instanceCount: 10, lastSeen: '2026-12-07T12:00:00.000Z' });
    const c = makeMachine({ id: 'c', hostname: 'node-1', instanceCount: 0, lastSeen: null });

    // zh-CN numeric 排序下「节点-2」在「节点-10」之前
    const byHostname = sortMachines([b, a, c], 'hostname', 'asc').map((m) => m.id);
    expect(byHostname.indexOf('a')).toBeLessThan(byHostname.indexOf('b'));
    expect(sortMachines([b, a, c], 'instanceCount', 'desc').map((m) => m.id)).toEqual(['b', 'a', 'c']);
    expect(sortMachines([b, a, c], 'instanceCount', 'asc').map((m) => m.id)).toEqual(['c', 'a', 'b']);
    expect(sortMachines([c, a, b], 'lastSeen', 'desc').map((m) => m.id)).toEqual(['b', 'a', 'c']);
    expect(sortMachines([c, b, a], 'lastSeen', 'asc').map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('computes usagePercent and usage thresholds safely', () => {
    expect(usagePercent(3, 10)).toBe(30);
    expect(usagePercent(0, 0)).toBe(0);
    expect(isHighUsage(79.9)).toBe(false);
    expect(isHighUsage(80)).toBe(true);
    expect(isCriticalUsage(89.9)).toBe(false);
    expect(isCriticalUsage(90)).toBe(true);
  });

  it('checks canRestartMachine for online, busy, offline, and unknown', () => {
    expect(canRestartMachine('online')).toBe(true);
    expect(canRestartMachine('busy')).toBe(true);
    expect(canRestartMachine('offline')).toBe(false);
    expect(canRestartMachine('unknown')).toBe(false);
  });

  it('sorts machine sessions strictly by created_at descending', () => {
    const s1 = makeSession({ id: 'old-connected', status: 'connected', created_at: '2026-12-07T09:00:00.000Z' });
    const s2 = makeSession({ id: 'new-created', status: 'created', created_at: '2026-12-07T11:00:00.000Z' });
    const s3 = makeSession({ id: 'mid-connected', status: 'connected', created_at: '2026-12-07T10:00:00.000Z' });
    expect(sortMachineSessions([s1, s2, s3]).map((s) => s.id)).toEqual([
      'new-created',
      'mid-connected',
      'old-connected',
    ]);
  });

  it('resolves hostnameOf with fallback to machineId', () => {
    const items = [makeMachine({ id: 'm-1', hostname: 'gpu-node-01' })];
    expect(hostnameOf(items, 'm-1')).toBe('gpu-node-01');
    expect(hostnameOf(items, 'missing-id')).toBe('missing-id');
  });
});

describe('getBatchAvailability (AC-machines-36)', () => {
  it('enables both actions at 100 machines and disables both at 101 machines', () => {
    const hundred = Array.from({ length: 100 }, (_, i) => ({ status: i === 0 ? 'online' : 'offline' }) as const);
    const avail100 = getBatchAvailability(hundred);
    expect(avail100.canRestart).toBe(true);
    expect(avail100.canHealthCheck).toBe(true);
    expect(avail100.onlineCount).toBe(1);

    const hundredOne = Array.from({ length: 101 }, () => ({ status: 'online' }) as const);
    const avail101 = getBatchAvailability(hundredOne);
    expect(avail101.overLimit).toBe(true);
    expect(avail101.canRestart).toBe(false);
    expect(avail101.canHealthCheck).toBe(false);
    expect(avail101.restartDisabledReason).toBe('一次最多操作 100 台机器，请减少选择');
    expect(avail101.healthDisabledReason).toBe('一次最多操作 100 台机器，请减少选择');
  });

  it('disables only batch restart when all selected machines are offline', () => {
    const offlineOnly = [{ status: 'offline' as const }];
    const avail = getBatchAvailability(offlineOnly);
    expect(avail.canRestart).toBe(false);
    expect(avail.restartDisabledReason).toBe('所选机器都不在线');
    expect(avail.canHealthCheck).toBe(true);
  });
});
