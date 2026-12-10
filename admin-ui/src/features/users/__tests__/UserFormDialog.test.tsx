import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { UserFormDialog } from '../components/UserFormDialog';

const mockUseUserDetail = vi.fn();
const mockUpdateMutateAsync = vi.fn();
const mockUseCurrentUser = vi.fn();

vi.mock('../api', () => ({
  useUserDetail: (...args: unknown[]) => mockUseUserDetail(...args),
  useUpdateUser: () => ({ mutateAsync: mockUpdateMutateAsync, isPending: false }),
}));

vi.mock('@/api/queries', () => ({
  useCurrentUser: () => mockUseCurrentUser(),
}));

const sampleUser = {
  id: 12,
  username: 'zhang_san',
  email: 'zhang@example.com',
  role: 'user',
  status: 'active',
  credits: 1200,
  webhook_url: 'https://hook.example.com/u12',
  allow_cloud: false,
  created_at: '2026-12-01T10:00:00.000Z',
};

describe('UserFormDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseUserDetail.mockReturnValue({
      data: sampleUser,
      isPending: false,
      error: null,
      refetch: vi.fn(),
    });
    mockUseCurrentUser.mockReturnValue({
      data: { id: 99, username: 'admin', role: 'admin' },
    });
  });

  it('无改动时保存禁用；只改邮箱时仅提交 email；编辑自己出现提示', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    mockUpdateMutateAsync.mockResolvedValue({ success: true });

    const { rerender } = renderWithApp(
      <UserFormDialog open onOpenChange={onOpenChange} user={{ id: 12, username: 'zhang_san' }} />
    );

    expect(screen.getByText('用户名不可修改')).toBeInTheDocument();
    expect(screen.queryByTestId('user-form-self-warning')).not.toBeInTheDocument();
    expect(screen.getByTestId('user-form-submit')).toBeDisabled();

    const emailInput = screen.getByTestId('user-form-email');
    await user.clear(emailInput);
    await user.type(emailInput, 'new@example.com');
    expect(screen.getByTestId('user-form-submit')).not.toBeDisabled();

    await user.click(screen.getByTestId('user-form-submit'));
    await waitFor(() => {
      expect(mockUpdateMutateAsync).toHaveBeenCalledWith({
        id: 12,
        body: { email: 'new@example.com' },
      });
    });

    // 编辑自己时出现警告
    mockUseCurrentUser.mockReturnValue({ data: { id: 12, username: 'zhang_san', role: 'admin' } });
    rerender(<UserFormDialog open onOpenChange={onOpenChange} user={{ id: 12, username: 'zhang_san' }} />);
    expect(screen.getByTestId('user-form-self-warning')).toHaveTextContent('你正在修改自己的账号');
  });

  it('开启「允许使用云端浏览器」开关后提交体带 allowCloud（云端浏览器池化调度）', async () => {
    const user = userEvent.setup();
    mockUpdateMutateAsync.mockResolvedValue({ success: true });

    renderWithApp(<UserFormDialog open onOpenChange={vi.fn()} user={{ id: 12, username: 'zhang_san' }} />);

    // 旁边一句说明：云端会话不支持文件上传和共享登录态
    expect(screen.getByText(/云端会话不支持文件上传和共享登录态/)).toBeInTheDocument();

    await user.click(screen.getByTestId('user-form-allow-cloud'));
    await user.click(screen.getByTestId('user-form-submit'));
    await waitFor(() => {
      expect(mockUpdateMutateAsync).toHaveBeenCalledWith({
        id: 12,
        body: { allowCloud: true },
      });
    });
  });

  it('清除按钮清空邮箱与 Webhook 并提示「保存后将清空」，提交空字符串', async () => {
    const user = userEvent.setup();
    mockUpdateMutateAsync.mockResolvedValue({ success: true });

    renderWithApp(<UserFormDialog open onOpenChange={vi.fn()} user={{ id: 12, username: 'zhang_san' }} />);

    await user.click(screen.getByTestId('user-form-email-clear'));
    await user.click(screen.getByTestId('user-form-webhook-clear'));

    expect(screen.getAllByText('保存后将清空')).toHaveLength(2);
    await user.click(screen.getByTestId('user-form-submit'));
    await waitFor(() => {
      expect(mockUpdateMutateAsync).toHaveBeenCalledWith({
        id: 12,
        body: { email: '', webhook_url: '' },
      });
    });
  });

  it('有改动关闭先弹 discard-dialog 且焦点在「继续编辑」，回车不关闭表单，点放弃才关', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    renderWithApp(<UserFormDialog open onOpenChange={onOpenChange} user={{ id: 12, username: 'zhang_san' }} />);

    await user.type(screen.getByTestId('user-form-new-password'), 'Password123');
    await user.click(screen.getByTestId('user-form-cancel'));

    const discard = await screen.findByTestId('discard-dialog');
    const keepEditing = within(discard).getByTestId('discard-dialog-cancel');
    expect(keepEditing).toHaveFocus();

    // 直接按回车 = 继续编辑
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByTestId('discard-dialog')).not.toBeInTheDocument());
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    // 再次取消并点放弃
    await user.click(screen.getByTestId('user-form-cancel'));
    const discard2 = await screen.findByTestId('discard-dialog');
    await user.click(within(discard2).getByTestId('discard-dialog-confirm'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
