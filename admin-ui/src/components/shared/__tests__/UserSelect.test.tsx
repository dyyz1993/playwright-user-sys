import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { UserSelect } from '../UserSelect';

describe('UserSelect', () => {
  it('searches users, selects enabled option, and disables options with disabledReason', async () => {
    const onChange = vi.fn();
    const onSearch = vi.fn().mockResolvedValue([
      { id: 1, username: 'alice', credits: 1200 },
      { id: 2, username: 'bob', credits: 50, disabledReason: '没有 API Key' },
    ]);
    const onLookup = vi.fn().mockResolvedValue(null);
    const user = userEvent.setup();

    renderWithApp(<UserSelect value={null} onChange={onChange} onSearch={onSearch} onLookup={onLookup} />);

    await user.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByTestId('user-select-option-1')).toBeInTheDocument());

    const disabledOpt = screen.getByTestId('user-select-option-2');
    expect(disabledOpt).toBeDisabled();
    expect(disabledOpt).toHaveAttribute('aria-disabled', 'true');
    expect(disabledOpt).toHaveTextContent('没有 API Key');

    await user.click(disabledOpt);
    expect(onChange).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('user-select-option-1'));
    expect(onChange).toHaveBeenCalledWith(1);
  });

  it('uses custom testId prefix when provided and looks up initial value', async () => {
    const onLookup = vi.fn().mockResolvedValue({ id: 9, username: 'charlie', credits: 300 });
    renderWithApp(
      <UserSelect
        value={9}
        onChange={vi.fn()}
        testId="credits-user-select"
        onSearch={vi.fn().mockResolvedValue([])}
        onLookup={onLookup}
      />
    );
    expect(screen.getByTestId('credits-user-select')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('charlie')).toBeInTheDocument());
  });
});
