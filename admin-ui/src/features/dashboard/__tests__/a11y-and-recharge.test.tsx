import { createEvent, fireEvent, screen } from '@testing-library/react';
import { useRef } from 'react';
import { useForm } from 'react-hook-form';
import { describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import { renderWithApp } from '@/test/render';
import { MachineStatusCard } from '../components/MachineStatusCard';
import { QuickRechargeForm } from '../components/QuickRechargeForm';
import { RECHARGE_PRESETS } from '../constants';
import type { QuickRechargeFormData, QuickRechargeFormInput } from '../schemas';
import type { DashboardMachine } from '../types';

const ONLINE_MACHINE: DashboardMachine = {
  id: 'gpu-node-01',
  hostname: 'gpu-node-01',
  ip: '192.0.2.11',
  grpcPort: 50051,
  proxyPort: 8080,
  cpuUsage: 32,
  memoryUsage: 41,
  diskUsage: 12,
  instanceCount: 3,
  maxInstances: 10,
  status: 'online',
  lastSeen: '2026-12-07T11:20:00.000Z',
  activeSessions: 3,
  healthStatus: 'healthy',
  backendType: 'local' as const,
  schedulingTier: 'primary' as const,
  remoteProviders: null,
};

function QuickRechargeHarness() {
  const form = useForm<QuickRechargeFormInput, unknown, QuickRechargeFormData>({
    defaultValues: { userId: 11, amount: '', reason: '' },
  });
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const userSelectAnchorRef = useRef<HTMLDivElement | null>(null);

  return (
    <Dialog open onOpenChange={vi.fn()}>
      <DialogContent>
        <QuickRechargeForm
          form={form}
          selectedUserId={11}
          selectedUserCredits={1200}
          submitting={false}
          inputsDisabled={false}
          submitDisabled={false}
          amountInputRef={amountInputRef}
          userSelectAnchorRef={userSelectAnchorRef}
          onSearch={vi.fn().mockResolvedValue([{ id: 11, username: 'alice', credits: 1200 }])}
          onLookup={vi.fn().mockResolvedValue({ id: 11, username: 'alice', credits: 1200 })}
          onUserChange={vi.fn()}
          onPresetClick={vi.fn()}
          onCancel={vi.fn()}
          onSubmit={vi.fn().mockResolvedValue(undefined)}
        />
      </DialogContent>
    </Dialog>
  );
}

describe('Dashboard accessibility and quick recharge presets', () => {
  it('MachineStatusCard names CPU, memory, and disk progress bars', () => {
    renderWithApp(
      <TooltipProvider>
        <MachineStatusCard
          machine={ONLINE_MACHINE}
          isChecking={false}
          onOpenDetail={vi.fn()}
          onHealthCheck={vi.fn()}
          onRequestRestart={vi.fn()}
        />
      </TooltipProvider>
    );

    expect(screen.getByRole('progressbar', { name: 'CPU 使用率' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '内存 使用率' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '磁盘 使用率' })).toBeInTheDocument();
  });

  it('QuickRechargeForm preset buttons prevent mousedown default to avoid onBlur layout shift', () => {
    renderWithApp(<QuickRechargeHarness />);

    for (const preset of RECHARGE_PRESETS) {
      const btn = screen.getByTestId(`quick-recharge-preset-${preset}`);
      const event = createEvent.mouseDown(btn);
      fireEvent(btn, event);
      expect(event.defaultPrevented).toBe(true);
    }
  });
});
