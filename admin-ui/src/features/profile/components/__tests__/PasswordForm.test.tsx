import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PasswordForm } from '../PasswordForm';

vi.mock('@/features/profile/api', () => ({
  useChangePassword: () => ({ mutateAsync: vi.fn().mockResolvedValue(null), isPending: false }),
}));

describe('PasswordForm 可访问性（axe label）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('三个密码输入框都通过 FormLabel 关联到 input 本身（id 落在 input 上，不是包裹层）', () => {
    render(<PasswordForm />);

    const current = screen.getByTestId('profile-current-password');
    const fresh = screen.getByTestId('profile-new-password');
    const confirm = screen.getByTestId('profile-confirm-password');

    // FormControl 必须直接包住 Input：label 的 htmlFor 指到 input 自己
    expect(current).toHaveAttribute('id');
    expect(fresh).toHaveAttribute('id');
    expect(confirm).toHaveAttribute('id');

    expect(screen.getByLabelText('当前密码')).toBe(current);
    expect(screen.getByLabelText('新密码')).toBe(fresh);
    expect(screen.getByLabelText('确认新密码')).toBe(confirm);
  });

  it('新密码的显示 / 隐藏按钮仍然可用', () => {
    render(<PasswordForm />);
    const toggle = screen.getByTestId('profile-new-password-toggle');
    expect(toggle).toHaveAttribute('aria-label', '显示新密码');
    expect(screen.getByTestId('profile-new-password')).toHaveAttribute('type', 'password');
  });
});
