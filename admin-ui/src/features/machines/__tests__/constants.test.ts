import { describe, expect, it } from 'vitest';
import { machineStatusView } from '@/lib/status-labels';
import {
  CRITICAL_USAGE_THRESHOLD,
  DEFAULT_MAX_INSTANCES,
  HIGH_USAGE_THRESHOLD,
  INSTANCE_USAGE_WARNING_THRESHOLD,
  MACHINE_STATUS_OPTIONS,
  MAX_BATCH_MACHINES,
  MAX_MACHINE_INSTANCES,
} from '../constants';

describe('machines constants', () => {
  it('defines status filter options using status-labels', () => {
    expect(MACHINE_STATUS_OPTIONS).toEqual([
      { value: undefined, label: '全部状态' },
      { value: 'online', label: machineStatusView('online').label },
      { value: 'offline', label: machineStatusView('offline').label },
      { value: 'busy', label: machineStatusView('busy').label },
    ]);
    expect(MACHINE_STATUS_OPTIONS.slice(1).map((opt) => opt.label)).toEqual(['在线', '离线', '繁忙']);
  });

  it('defines usage thresholds and limits', () => {
    expect(HIGH_USAGE_THRESHOLD).toBe(80);
    expect(CRITICAL_USAGE_THRESHOLD).toBe(90);
    expect(INSTANCE_USAGE_WARNING_THRESHOLD).toBe(90);
    expect(MAX_BATCH_MACHINES).toBe(100);
    expect(MAX_MACHINE_INSTANCES).toBe(1000);
    expect(DEFAULT_MAX_INSTANCES).toBe(10);
  });
});
