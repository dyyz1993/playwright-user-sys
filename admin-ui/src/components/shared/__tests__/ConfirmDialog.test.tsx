import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { ConfirmDialog } from '../ConfirmDialog';

describe('ConfirmDialog', () => {
  it('focuses cancel button when destructive is true', async () => {
    renderWithApp(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="删除用户？"
        description="删除后不可恢复"
        destructive
        onConfirm={vi.fn()}
      />
    );
    await waitFor(() => {
      expect(screen.getByTestId('confirm-dialog-cancel')).toHaveFocus();
    });
  });

  it('focuses confirm button when destructive is false', async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<ConfirmDialog open onOpenChange={vi.fn()} title="确认执行？" onConfirm={onConfirm} />);
    await waitFor(() => {
      expect(screen.getByTestId('confirm-dialog-confirm')).toHaveFocus();
    });
    await user.click(screen.getByTestId('confirm-dialog-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
