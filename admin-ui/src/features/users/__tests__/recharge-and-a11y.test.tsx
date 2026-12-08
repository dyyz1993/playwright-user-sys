import { createEvent, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { BatchCreateResult } from '../components/BatchCreateResult';
import { BatchRechargeDialog } from '../components/BatchRechargeDialog';
import { RechargeDialog } from '../components/RechargeDialog';
import { RECHARGE_PRESETS } from '../constants';

vi.mock('../api', () => ({
  useRechargeUser: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useBatchRechargeUsers: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

describe('Users recharge preset mousedown and batch progress accessibility', () => {
  it('RechargeDialog preset buttons prevent mousedown default to avoid onBlur layout shift', () => {
    renderWithApp(
      <RechargeDialog open onOpenChange={vi.fn()} user={{ id: 1, username: 'alice', credits: 1000 }} onDone={vi.fn()} />
    );

    for (const preset of RECHARGE_PRESETS) {
      const btn = screen.getByTestId(`recharge-preset-${preset}`);
      const event = createEvent.mouseDown(btn);
      fireEvent(btn, event);
      expect(event.defaultPrevented).toBe(true);
    }
  });

  it('BatchRechargeDialog preset buttons prevent mousedown default to avoid onBlur layout shift', () => {
    renderWithApp(
      <BatchRechargeDialog
        open
        onOpenChange={vi.fn()}
        users={[
          { id: 1, username: 'alice' },
          { id: 2, username: 'bob' },
        ]}
        onDone={vi.fn()}
      />
    );

    for (const preset of RECHARGE_PRESETS) {
      const btn = screen.getByTestId(`batch-recharge-preset-${preset}`);
      const event = createEvent.mouseDown(btn);
      fireEvent(btn, event);
      expect(event.defaultPrevented).toBe(true);
    }
  });

  it('BatchCreateResult running progress bar has accessible name', () => {
    renderWithApp(
      <BatchCreateResult
        phase="running"
        total={5}
        currentUsername="team-02"
        rows={[{ username: 'team-01', ok: true, password: 'Password1', apiKey: 'sk-1' }]}
        stopped={false}
        stopping={false}
        onStop={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByRole('progressbar', { name: '批量创建进度' })).toBeInTheDocument();
  });
});
