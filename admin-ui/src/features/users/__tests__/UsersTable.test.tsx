import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { UsersTable } from '../components/UsersTable';
import type { UserListItem } from '../types';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', { value: ResizeObserverMock, configurable: true });
  }
});

const sampleUsers: UserListItem[] = [
  {
    id: 1,
    username: 'zhang_san',
    email: 'zhang@example.com',
    role: 'user',
    status: 'active',
    credits: 1200,
    created_at: '2026-12-01T10:00:00.000Z',
    has_api_key: true,
    allow_cloud: false,
  },
  {
    id: 2,
    username: 'admin_ops',
    email: null,
    role: 'admin',
    status: 'active',
    credits: 3450,
    created_at: '2026-11-28T09:12:33.000Z',
    has_api_key: true,
    allow_cloud: false,
  },
];

describe('UsersTable', () => {
  it('渲染头像、徽标、千分位积分、空邮箱「—」与管理员禁用删除按钮', () => {
    renderWithApp(
      <UsersTable
        items={sampleUsers}
        total={2}
        page={1}
        pageSize={20}
        totalPages={1}
        isPending={false}
        isRefetching={false}
        error={null}
        hasActiveFilters={false}
        sort={{ field: 'created_at', order: 'desc' }}
        selectedIds={[]}
        onSortChange={vi.fn()}
        onSelectedIdsChange={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onRetry={vi.fn()}
        onCreateUser={vi.fn()}
        onResetFilters={vi.fn()}
        onRowClick={vi.fn()}
        onRecharge={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByTestId('users-table')).toBeInTheDocument();
    const row1 = screen.getAllByText('zhang_san')[0]?.closest('tr');
    expect(row1).toBeTruthy();
    if (row1) {
      expect(within(row1).getByText('zhang@example.com')).toBeInTheDocument();
      expect(within(row1).getByText('普通用户')).toBeInTheDocument();
      expect(within(row1).getByText('正常')).toBeInTheDocument();
      expect(within(row1).getByText('1,200')).toBeInTheDocument();
      expect(within(row1).getByTestId('user-row-delete')).not.toBeDisabled();
    }

    const row2 = screen.getAllByText('admin_ops')[0]?.closest('tr');
    expect(row2).toBeTruthy();
    if (row2) {
      expect(within(row2).getByText('—')).toBeInTheDocument();
      expect(within(row2).getByText('管理员')).toBeInTheDocument();
      expect(within(row2).getByText('3,450')).toBeInTheDocument();
      expect(within(row2).getByTestId('user-row-delete')).toBeDisabled();
    }
  });

  it('点行内按钮与更多菜单项不触发 onRowClick，且 Playground 链接地址正确', async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onRecharge = vi.fn();
    const onEdit = vi.fn();
    const onDelete = vi.fn();

    renderWithApp(
      <UsersTable
        items={sampleUsers}
        total={2}
        page={1}
        pageSize={20}
        totalPages={1}
        isPending={false}
        isRefetching={false}
        error={null}
        hasActiveFilters={false}
        sort={{ field: 'created_at', order: 'desc' }}
        selectedIds={[]}
        onSortChange={vi.fn()}
        onSelectedIdsChange={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onRetry={vi.fn()}
        onCreateUser={vi.fn()}
        onResetFilters={vi.fn()}
        onRowClick={onRowClick}
        onRecharge={onRecharge}
        onEdit={onEdit}
        onDelete={onDelete}
      />
    );

    const row1 = screen.getAllByText('zhang_san')[0]?.closest('tr');
    expect(row1).toBeTruthy();
    if (!row1) return;

    await user.click(within(row1).getByTestId('user-row-recharge'));
    await user.click(within(row1).getByTestId('user-row-edit'));
    await user.click(within(row1).getByTestId('user-row-delete'));
    expect(onRecharge).toHaveBeenCalledWith(sampleUsers[0]);
    expect(onEdit).toHaveBeenCalledWith(sampleUsers[0]);
    expect(onDelete).toHaveBeenCalledWith(sampleUsers[0]);
    expect(onRowClick).not.toHaveBeenCalled();

    const moreBtn = within(row1).getByTestId('user-row-more');
    expect(moreBtn).toHaveAccessibleName('更多操作');
    await user.click(moreBtn);
    const playgroundLink = await screen.findByTestId('user-row-playground');
    expect(playgroundLink).toHaveTextContent('在 API Playground 中使用');
    expect(playgroundLink.getAttribute('href')).toBe('/playground?user=1');
    expect(onRowClick).not.toHaveBeenCalled();

    // 关闭菜单后点击行本身触发 onRowClick
    await user.keyboard('{Escape}');
    await user.click(within(row1).getByText('zhang_san'));
    expect(onRowClick).toHaveBeenCalledWith(sampleUsers[0]);
  });

  it('空数据与筛选无匹配时显示对应空态，total 为 0 时不渲染分页条', () => {
    const { rerender } = renderWithApp(
      <UsersTable
        items={[]}
        total={0}
        page={1}
        pageSize={20}
        totalPages={0}
        isPending={false}
        isRefetching={false}
        error={null}
        hasActiveFilters={false}
        sort={{ field: 'created_at', order: 'desc' }}
        selectedIds={[]}
        onSortChange={vi.fn()}
        onSelectedIdsChange={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onRetry={vi.fn()}
        onCreateUser={vi.fn()}
        onResetFilters={vi.fn()}
        onRowClick={vi.fn()}
        onRecharge={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByTestId('users-table-empty')).toBeInTheDocument();
    expect(screen.getByText('暂无用户')).toBeInTheDocument();
    expect(screen.queryByTestId('users-pagination')).not.toBeInTheDocument();

    rerender(
      <UsersTable
        items={[]}
        total={0}
        page={1}
        pageSize={20}
        totalPages={0}
        isPending={false}
        isRefetching={false}
        error={null}
        hasActiveFilters
        sort={{ field: 'created_at', order: 'desc' }}
        selectedIds={[]}
        onSortChange={vi.fn()}
        onSelectedIdsChange={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onRetry={vi.fn()}
        onCreateUser={vi.fn()}
        onResetFilters={vi.fn()}
        onRowClick={vi.fn()}
        onRecharge={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    expect(screen.getByText('没有匹配的用户')).toBeInTheDocument();
  });

  it('手机卡片视图点击卡片打开抽屉，卡片内按钮与更多菜单不触发行点击', async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onRecharge = vi.fn();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const onSelectedIdsChange = vi.fn();

    renderWithApp(
      <UsersTable
        items={sampleUsers}
        total={2}
        page={1}
        pageSize={20}
        totalPages={1}
        isPending={false}
        isRefetching={false}
        error={null}
        hasActiveFilters={false}
        sort={{ field: 'created_at', order: 'desc' }}
        selectedIds={[]}
        onSortChange={vi.fn()}
        onSelectedIdsChange={onSelectedIdsChange}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onRetry={vi.fn()}
        onCreateUser={vi.fn()}
        onResetFilters={vi.fn()}
        onRowClick={onRowClick}
        onRecharge={onRecharge}
        onEdit={onEdit}
        onDelete={onDelete}
      />
    );

    const mobileCard1 = document.querySelector('li[data-row-id="1"]');
    expect(mobileCard1).toBeTruthy();
    if (!mobileCard1 || !(mobileCard1 instanceof HTMLElement)) return;

    await user.click(within(mobileCard1).getByRole('checkbox', { name: '选择此行' }));
    expect(onSelectedIdsChange).toHaveBeenCalledWith(['1']);
    await user.click(within(mobileCard1).getByTestId('user-row-recharge'));
    await user.click(within(mobileCard1).getByTestId('user-row-edit'));
    await user.click(within(mobileCard1).getByTestId('user-row-delete'));
    expect(onRecharge).toHaveBeenCalledWith(sampleUsers[0]);
    expect(onEdit).toHaveBeenCalledWith(sampleUsers[0]);
    expect(onDelete).toHaveBeenCalledWith(sampleUsers[0]);
    expect(onRowClick).not.toHaveBeenCalled();

    await user.click(within(mobileCard1).getByTestId('user-row-more'));
    const mobilePlayground = await screen.findByTestId('user-row-playground');
    expect(mobilePlayground.getAttribute('href')).toBe('/playground?user=1');
    await user.keyboard('{Escape}');

    await user.click(within(mobileCard1).getByText('zhang_san'));
    expect(onRowClick).toHaveBeenCalledWith(sampleUsers[0]);
  });

  it('列表加载失败显示 users-table-error 与 error-retry 按钮', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();

    renderWithApp(
      <UsersTable
        items={[]}
        total={0}
        page={1}
        pageSize={20}
        totalPages={0}
        isPending={false}
        isRefetching={false}
        error={new Error('服务异常')}
        hasActiveFilters={false}
        sort={{ field: 'created_at', order: 'desc' }}
        selectedIds={[]}
        onSortChange={vi.fn()}
        onSelectedIdsChange={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        onRetry={onRetry}
        onCreateUser={vi.fn()}
        onResetFilters={vi.fn()}
        onRowClick={vi.fn()}
        onRecharge={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    const errorBox = screen.getByTestId('users-table-error');
    expect(errorBox).toHaveTextContent('用户列表加载失败');
    await user.click(within(errorBox).getByTestId('error-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
