import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { useLocation } from 'react-router-dom';
import { QuickCreateUserDialog } from '../QuickCreateUserDialog';

type HarnessProps = {
  onSubmit: (payload: {
    username: string;
    password: string;
    role: 'admin' | 'user';
    email?: string;
    credits?: number;
  }) => Promise<{ id: number; api_key: string }>;
  onCreated?: (user: { id: number; api_key: string }) => void;
};

/** 带一个触发按钮的快速创建用户对话框：点按钮打开（和页面里的用法一致） */
function Harness({ onSubmit, onCreated }: HarnessProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
        新建用户
      </button>
      <QuickCreateUserDialog open={open} onOpenChange={setOpen} onSubmit={onSubmit} onCreated={onCreated} />
    </>
  );
}

function LocationEcho() {
  const location = useLocation();
  return <div data-testid="location-echo">{`${location.pathname}${location.search}`}</div>;
}

describe('QuickCreateUserDialog（共享，A2.10 / C5.15 / 06 §11.7）', () => {
  it('打开后焦点在用户名输入框；密码框有可访问名称；预填密码可切换显示', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness onSubmit={vi.fn()} />);

    await user.click(screen.getByTestId('trigger'));
    await waitFor(() => expect(screen.getByTestId('quick-create-username')).toHaveFocus());
    expect(screen.getByLabelText('初始密码')).toHaveAttribute('type', 'password');
    await user.click(screen.getByTestId('quick-create-password-toggle'));
    expect(screen.getByLabelText('初始密码')).toHaveAttribute('type', 'text');
    // 17 个固定锚点存在（不含结果态专用的 7 个）
    for (const id of [
      'quick-create-user-dialog',
      'quick-create-username',
      'quick-create-email',
      'quick-create-password',
      'quick-create-password-toggle',
      'quick-create-regenerate',
      'quick-create-role',
      'quick-create-credits',
      'quick-create-submit',
      'quick-create-cancel',
    ]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
  });

  it('校验：用户名太短显示规格文案', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness onSubmit={vi.fn()} />);

    await user.click(screen.getByTestId('trigger'));
    await user.type(screen.getByTestId('quick-create-username'), 'ab');
    await user.click(screen.getByTestId('quick-create-submit'));
    expect(screen.getByText('用户名至少 3 个字符')).toBeInTheDocument();
  });

  it('有未保存的改动时关闭先弹放弃确认：焦点在「继续编辑」，回车是继续编辑，「放弃」是红色（A2.10 第 12 条）', async () => {
    const user = userEvent.setup();

    function DiscardHarness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
            新建用户
          </button>
          <QuickCreateUserDialog
            open={open}
            onOpenChange={setOpen}
            onSubmit={vi.fn().mockResolvedValue({ id: 1, api_key: 'sk' })}
          />
        </>
      );
    }
    renderWithApp(<DiscardHarness />);

    await user.click(screen.getByTestId('trigger'));
    await user.type(screen.getByTestId('quick-create-username'), 'newuser');
    await user.click(screen.getByTestId('quick-create-cancel'));

    const discard = screen.getByTestId('discard-dialog');
    expect(discard).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('discard-dialog-cancel')).toHaveFocus());

    // 回车 = 继续编辑：确认框关闭、主对话框还在、内容不丢
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByTestId('discard-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('quick-create-user-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('quick-create-username')).toHaveValue('newuser');

    // 再取消 → 点红色「放弃」：整个对话框关闭
    await user.click(screen.getByTestId('quick-create-cancel'));
    await waitFor(() => expect(screen.getByTestId('discard-dialog')).toBeInTheDocument());
    expect(screen.getByTestId('discard-dialog-confirm')).toHaveTextContent('放弃');
    await user.click(screen.getByTestId('discard-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('quick-create-user-dialog')).not.toBeInTheDocument());
  });

  it('提交中：「创建中…」并禁用，取消与关闭禁用，Esc 和遮罩都关不掉（A2.10 第 8 条）', async () => {
    const user = userEvent.setup();
    let resolveSubmit: (value: { id: number; api_key: string }) => void = () => {};
    const onSubmit = vi.fn().mockImplementation(
      () =>
        new Promise<{ id: number; api_key: string }>((resolve) => {
          resolveSubmit = resolve;
        })
    );
    renderWithApp(<Harness onSubmit={onSubmit} />);

    await user.click(screen.getByTestId('trigger'));
    await user.type(screen.getByTestId('quick-create-username'), 'newuser');
    await user.click(screen.getByTestId('quick-create-submit'));

    const submitButton = screen.getByTestId('quick-create-submit');
    await waitFor(() => expect(submitButton).toHaveTextContent('创建中…'));
    expect(submitButton).toBeDisabled();
    expect(screen.getByTestId('quick-create-cancel')).toBeDisabled();
    expect(screen.getByRole('button', { name: '关闭' })).toBeDisabled();

    await user.keyboard('{Escape}');
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    if (overlay) fireEvent.pointerDown(overlay);
    expect(screen.getByTestId('quick-create-user-dialog')).toBeInTheDocument();

    resolveSubmit({ id: 7, api_key: 'sk-key' });
    await waitFor(() => expect(screen.getByTestId('quick-create-result')).toBeInTheDocument());
  });

  it('成功：结果态标题用创建的用户名；没传 onCreated 时「查看用户」自己跳 /users?user=<id>（A2.10 第 9、11 条）', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({ id: 42, api_key: 'sk-created-key' });
    renderWithApp(
      <>
        <LocationEcho />
        <Harness onSubmit={onSubmit} />
      </>,
      { route: '/dashboard' }
    );

    await user.click(screen.getByTestId('trigger'));
    await user.type(screen.getByTestId('quick-create-username'), 'test_alice');
    await user.click(screen.getByTestId('quick-create-submit'));

    const result = await screen.findByTestId('quick-create-result');
    expect(screen.getByTestId('quick-create-result-password')).toBeInTheDocument();
    expect(screen.getByTestId('quick-create-result-key')).toHaveTextContent('sk-created-key');
    expect(result).toHaveTextContent('用户「test_alice」创建成功');

    await user.click(screen.getByTestId('quick-create-result-view-user'));
    await waitFor(() => expect(screen.getByTestId('location-echo')).toHaveTextContent('/users?user=42'));
  });

  it('已在 /users 时「查看用户」保留筛选参数只加 user=<id>（A2.10 第 11 条）', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({ id: 9, api_key: 'sk-k' });
    renderWithApp(
      <>
        <LocationEcho />
        <Harness onSubmit={onSubmit} />
      </>,
      { route: '/users?q=alice&page=2' }
    );

    await user.click(screen.getByTestId('trigger'));
    await user.type(screen.getByTestId('quick-create-username'), 'test_bob');
    await user.click(screen.getByTestId('quick-create-submit'));
    await screen.findByTestId('quick-create-result');
    await user.click(screen.getByTestId('quick-create-result-view-user'));

    await waitFor(() => expect(screen.getByTestId('location-echo')).toHaveTextContent('/users?q=alice&page=2&user=9'));
  });

  it('传了 onCreated：「查看用户」交给调用方，对话框关闭', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({ id: 42, api_key: 'sk-created-key' });
    const onCreated = vi.fn();
    renderWithApp(<Harness onSubmit={onSubmit} onCreated={onCreated} />);

    await user.click(screen.getByTestId('trigger'));
    await user.type(screen.getByTestId('quick-create-username'), 'newuser');
    await user.click(screen.getByTestId('quick-create-submit'));
    await screen.findByTestId('quick-create-result');
    await user.click(screen.getByTestId('quick-create-result-view-user'));

    expect(onCreated).toHaveBeenCalledWith({ id: 42, api_key: 'sk-created-key' });
    await waitFor(() => expect(screen.queryByTestId('quick-create-user-dialog')).not.toBeInTheDocument());
  });

  it('关闭后焦点回到打开它的按钮（不依赖浏览器是否在点击时聚焦按钮）', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness onSubmit={vi.fn()} />);

    // 模拟点击不聚焦按钮的浏览器：焦点先在别的控件上
    const other = document.createElement('button');
    other.type = 'button';
    other.dataset.testid = 'other-control';
    document.body.appendChild(other);
    other.focus();

    fireEvent.click(screen.getByTestId('trigger'));
    await waitFor(() => expect(screen.getByTestId('quick-create-username')).toHaveFocus());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('quick-create-user-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('trigger')).toHaveFocus());
    other.remove();
  });
});
