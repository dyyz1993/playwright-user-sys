import { render, screen } from '@testing-library/react';
import { fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { UserListItem } from '../../types';
import { UserMobileCard } from '../UserMobileCard';

const USER = {
  id: 7,
  username: 'alice',
  email: 'alice@example.com',
  role: 'user',
  status: 'active',
  credits: 100,
  created_at: '2026-01-01T00:00:00Z',
} as UserListItem;

function renderCard() {
  const handlers = {
    selected: false,
    onSelectChange: vi.fn(),
    onRowClick: vi.fn(),
    onRecharge: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
  };
  const view = render(
    <UserMobileCard
      user={USER}
      selected={false}
      onSelectChange={handlers.onSelectChange}
      onRowClick={handlers.onRowClick}
      onRecharge={handlers.onRecharge}
      onEdit={handlers.onEdit}
      onDelete={handlers.onDelete}
    />
  );
  return { ...view, handlers };
}

describe('UserMobileCard 可访问性（axe nested-interactive）', () => {
  it('卡片根节点不是 role=button、不进 Tab 序：嵌套的链接和按钮不再被包在按钮语义里', () => {
    const { container } = renderCard();
    const card = container.firstElementChild as HTMLElement;
    expect(card).not.toBeNull();
    expect(card).not.toHaveAttribute('role', 'button');
    expect(card).not.toHaveAttribute('tabindex');
    // 防回归：勾选框、充值、编辑、删除、更多这些锚点保持原位
    expect(screen.getByTestId('user-row-recharge')).toBeInTheDocument();
    expect(screen.getByTestId('user-row-edit')).toBeInTheDocument();
    expect(screen.getByTestId('user-row-delete')).toBeInTheDocument();
    expect(screen.getByTestId('user-row-more')).toBeInTheDocument();
  });

  it('键盘用户有明确的「查看详情」入口：按钮可聚焦、点击打开详情抽屉', async () => {
    const { handlers } = renderCard();
    const user = userEvent.setup();
    const view = screen.getByTestId('user-row-view');
    await user.click(view);
    expect(handlers.onRowClick).toHaveBeenCalledWith(USER);
    view.focus();
    expect(view).toHaveFocus();
  });

  it('鼠标点卡片非交互区域仍然打开详情', () => {
    const { handlers } = renderCard();
    const card = screen.getByTestId('user-row-view').closest('div.space-y-2\\.5') as HTMLElement;
    fireEvent.click(card);
    expect(handlers.onRowClick).toHaveBeenCalledWith(USER);
  });

  it('「查看详情」按钮带用户名的可读名称', () => {
    renderCard();
    expect(screen.getByRole('button', { name: `查看 ${USER.username} 详情` })).toBeInTheDocument();
  });
});
