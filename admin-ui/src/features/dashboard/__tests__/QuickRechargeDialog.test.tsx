import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { lookupUser, searchUsers } from '../api';
import { QuickRechargeDialog } from '../components/QuickRechargeDialog';

vi.mock('../api', () => ({
  searchUsers: vi.fn(),
  lookupUser: vi.fn(),
}));

const ALICE = { id: 11, username: 'e2e_user_a', credits: 1200 };

const submit = vi.fn().mockResolvedValue({ id: 11, username: 'e2e_user_a', credits: 1300 });

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-testid="recharge-trigger" onClick={() => setOpen(true)}>
        充值
      </button>
      <QuickRechargeDialog open={open} onOpenChange={setOpen} onSubmit={submit} />
    </>
  );
}

describe('QuickRechargeDialog 用共享 UserSelect（A2.11）', () => {
  beforeEach(() => {
    vi.mocked(searchUsers).mockReset();
    vi.mocked(lookupUser).mockReset();
    vi.mocked(searchUsers).mockResolvedValue([ALICE]);
    vi.mocked(lookupUser).mockResolvedValue(ALICE);
    submit.mockClear();
  });

  it('打开对话框：焦点在共享 UserSelect 的触发按钮（combobox，可读名称含「选择用户」）', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness />);

    await user.click(screen.getByTestId('recharge-trigger'));
    const combobox = await screen.findByRole('combobox', { name: /选择用户/ });
    expect(combobox).toHaveFocus();
  });

  it('点击触发按钮后才出现搜索输入框并自动聚焦；选中后显示余额、金额框启用并聚焦（A2.11 第 3、6 条）', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness />);

    await user.click(screen.getByTestId('recharge-trigger'));
    const combobox = await screen.findByRole('combobox', { name: /选择用户/ });
    // 下拉没打开时搜索输入框不存在（共享 UserSelect 的交互模型），点开才有
    expect(screen.queryByTestId('quick-recharge-user-input')).not.toBeInTheDocument();
    await user.click(combobox);
    const input = await screen.findByTestId('quick-recharge-user-input');
    expect(input).toHaveFocus();

    await user.type(input, 'e2e');
    const option = await screen.findByTestId('quick-recharge-user-option-11');
    expect(option).toHaveAttribute('data-user-id', '11');
    expect(option).toHaveTextContent('e2e_user_a');
    expect(option).toHaveTextContent('1,200');
    await user.click(option);

    expect(screen.getByTestId('quick-recharge-selected')).toHaveTextContent('当前余额 1,200 积分');
    const amount = screen.getByTestId('quick-recharge-amount');
    expect(amount).toBeEnabled();
    expect(amount).toHaveFocus();
    expect(screen.getByTestId('quick-recharge-submit')).toBeDisabled();

    await user.click(screen.getByTestId('quick-recharge-preset-500'));
    expect(amount).toHaveValue('500');
    expect(amount).toHaveFocus();
  });

  it('Esc：下拉开着时只收起下拉（对话框不关），再按一次才关闭对话框（A2.11 第 5 条）', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness />);

    await user.click(screen.getByTestId('recharge-trigger'));
    await user.click(await screen.findByRole('combobox', { name: /选择用户/ }));
    await screen.findByTestId('quick-recharge-user-input');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('quick-recharge-user-input')).not.toBeInTheDocument());
    expect(screen.getByTestId('quick-recharge-dialog')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('quick-recharge-dialog')).not.toBeInTheDocument());
  });

  it('清除已选用户：余额提示消失、金额与备注清空、金额框禁用（A2.11 第 7 条）', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness />);

    await user.click(screen.getByTestId('recharge-trigger'));
    await user.click(await screen.findByRole('combobox', { name: /选择用户/ }));
    const input = await screen.findByTestId('quick-recharge-user-input');
    await user.type(input, 'e2e');
    await user.click(await screen.findByTestId('quick-recharge-user-option-11'));
    await user.type(screen.getByTestId('quick-recharge-amount'), '100');

    await user.click(screen.getByLabelText('清除选择'));
    expect(screen.queryByTestId('quick-recharge-selected')).not.toBeInTheDocument();
    expect(screen.getByTestId('quick-recharge-amount')).toBeDisabled();
    expect(screen.getByTestId('quick-recharge-amount')).toHaveValue('');
  });
});
