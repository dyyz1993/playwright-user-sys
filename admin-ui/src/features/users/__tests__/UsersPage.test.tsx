import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { renderWithApp } from '@/test/render';
import type * as UsersApi from '../api';
import UsersPage from '../components/UsersPage';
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

const mockUseUserList = vi.fn();
const mockDeleteMutateAsync = vi.fn();
const mockBatchDeleteMutateAsync = vi.fn();
const mockBatchRechargeMutateAsync = vi.fn();
const mockCreateMutateAsync = vi.fn();
const mockRechargeMutateAsync = vi.fn();
const mockUpdateMutateAsync = vi.fn();
const mockRevealMutateAsync = vi.fn();
const mockResetKeyMutateAsync = vi.fn();
const mockBatchCreateMutateAsync = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof UsersApi>();
  return {
    ...actual,
    useUserList: (...args: unknown[]) => mockUseUserList(...args),
    useUserDetail: () => ({
      data: {
        id: 1,
        username: 'zhang_san',
        email: 'zhang@example.com',
        role: 'user',
        status: 'active',
        credits: 1200,
        webhook_url: null,
        created_at: '2026-12-01T10:00:00.000Z',
      },
      isPending: false,
      error: null,
      refetch: vi.fn(),
    }),
    useUserSessionStats: () => ({
      data: { total_sessions: 3, total_duration: 120, total_credits_used: 30 },
      isPending: false,
      error: null,
      refetch: vi.fn(),
    }),
    useUserSessionList: () => ({
      data: { items: [], total: 0, page: 1, limit: 5, totalPages: 0 },
      isPending: false,
      error: null,
      refetch: vi.fn(),
    }),
    useUserLogList: () => ({
      data: { items: [], total: 0, page: 1, limit: 10, totalPages: 0 },
      isPending: false,
      error: null,
      refetch: vi.fn(),
    }),
    useCreateUser: () => ({ mutateAsync: mockCreateMutateAsync, isPending: false }),
    useUpdateUser: () => ({ mutateAsync: mockUpdateMutateAsync, isPending: false }),
    useDeleteUser: () => ({ mutateAsync: mockDeleteMutateAsync, isPending: false }),
    useBatchDeleteUsers: () => ({ mutateAsync: mockBatchDeleteMutateAsync, isPending: false }),
    useRechargeUser: () => ({ mutateAsync: mockRechargeMutateAsync, isPending: false }),
    useBatchRechargeUsers: () => ({ mutateAsync: mockBatchRechargeMutateAsync, isPending: false }),
    useRevealUserApiKey: () => ({ mutateAsync: mockRevealMutateAsync, isPending: false }),
    useResetUserApiKey: () => ({ mutateAsync: mockResetKeyMutateAsync, isPending: false }),
    useBatchCreateUsers: () => ({ mutateAsync: mockBatchCreateMutateAsync, isPending: false }),
  };
});

vi.mock('@/api/queries', () => ({
  useCurrentUser: () => ({
    data: { id: 99, username: 'admin', email: 'admin@example.com', role: 'admin', status: 'active', credits: 0 },
    isSuccess: true,
    isPending: false,
  }),
}));

const sampleItems: UserListItem[] = [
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
    username: 'wang_wu',
    email: 'wang@example.com',
    role: 'user',
    status: 'inactive',
    credits: 0,
    created_at: '2026-11-20T18:40:02.000Z',
    has_api_key: false,
    allow_cloud: false,
  },
];

describe('UsersPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseUserList.mockReturnValue({
      data: { items: sampleItems, total: 25, page: 1, limit: 20, totalPages: 2 },
      isPending: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });
  });

  it('从 URL 解析参数传给 useUserList，导出 CSV 链接只带筛选参数不含分页排序', () => {
    renderWithApp(<UsersPage />, {
      route: '/users?q=e2e&role=user&status=active&page=2&sort=credits&order=asc',
    });

    expect(mockUseUserList).toHaveBeenCalledWith({
      page: 2,
      pageSize: 20,
      q: 'e2e',
      role: 'user',
      status: 'active',
      sort: 'credits',
      order: 'asc',
    });

    const exportLink = screen.getByTestId('users-export');
    expect(exportLink.getAttribute('href')).toBe('/api/admin/users/export?search=e2e&role=user&status=active');
  });

  it('地址栏带 ?user=1 时打开用户详情抽屉，且列表 DOM 不包含 API Key', () => {
    renderWithApp(<UsersPage />, { route: '/users?user=1' });
    const drawer = screen.getByTestId('user-drawer');
    expect(drawer).toHaveAttribute('data-user-id', '1');
    expect(document.querySelector('[data-api-key]')).toBeNull();
  });

  it('勾选行后出现批量条，批量充值部分失败展示结果明细，翻页后清空勾选', async () => {
    const user = userEvent.setup();
    mockBatchRechargeMutateAsync.mockResolvedValue({
      recharged: [1],
      failed: [{ userId: 2, error: '用户不存在' }],
    });

    renderWithApp(<UsersPage />, { route: '/users' });

    const checkboxes = screen.getAllByRole('checkbox', { name: '选择此行' });
    await user.click(checkboxes[0]);
    expect(screen.getByTestId('batch-action-bar')).toHaveTextContent('已选 1 个用户');
    await user.click(checkboxes[1]);
    expect(screen.getByTestId('batch-action-bar')).toHaveTextContent('已选 2 个用户');

    await user.click(screen.getByTestId('users-batch-recharge'));
    await user.click(screen.getByTestId('batch-recharge-preset-100'));
    await user.click(screen.getByTestId('batch-recharge-submit'));

    await waitFor(() => {
      expect(mockBatchRechargeMutateAsync).toHaveBeenCalledWith({ userIds: [1, 2], credits: 100 });
    });
    const resultDialog = await screen.findByTestId('batch-result-dialog');
    expect(within(resultDialog).getByText('成功 1 个，失败 1 个')).toBeInTheDocument();
    expect(within(resultDialog).getByText('#2 wang_wu')).toBeInTheDocument();
    expect(within(resultDialog).getByText('用户不存在')).toBeInTheDocument();
    await user.click(within(resultDialog).getByRole('button', { name: '关闭' }));
    expect(screen.queryByTestId('batch-action-bar')).not.toBeInTheDocument();

    // 勾选后翻页清空
    await user.click(screen.getAllByRole('checkbox', { name: '选择此行' })[0]);
    expect(screen.getByTestId('batch-action-bar')).toBeInTheDocument();
    await user.click(screen.getByTestId('pagination-next'));
    expect(screen.queryByTestId('batch-action-bar')).not.toBeInTheDocument();
  });

  it('勾选多行后点批量删除弹出危险确认框（焦点在取消），确认后展示结果对话框', async () => {
    const user = userEvent.setup();
    mockBatchDeleteMutateAsync.mockResolvedValue({
      deleted: [1, 2],
      failed: [],
    });

    renderWithApp(<UsersPage />, { route: '/users' });

    const checkboxes = screen.getAllByRole('checkbox', { name: '选择此行' });
    await user.click(checkboxes[0]);
    await user.click(checkboxes[1]);
    await user.click(screen.getByTestId('users-batch-delete'));
    const confirmDialog = await screen.findByTestId('batch-delete-confirm');
    expect(within(confirmDialog).getByTestId('batch-delete-confirm-cancel')).toHaveFocus();
    await user.click(within(confirmDialog).getByTestId('batch-delete-confirm-confirm'));
    await waitFor(() => {
      expect(mockBatchDeleteMutateAsync).toHaveBeenCalledWith({ userIds: [1, 2] });
    });
    expect(await screen.findByTestId('batch-result-dialog')).toHaveTextContent('成功 2 个，失败 0 个');
  });

  it('标题区更多菜单打开批量创建对话框，单条删除 409 不关闭行', async () => {
    const user = userEvent.setup();
    mockDeleteMutateAsync.mockRejectedValue(new ApiError(409, 'user_has_active_sessions'));

    renderWithApp(<UsersPage />, { route: '/users' });

    await user.click(screen.getByTestId('users-more'));
    await user.click(await screen.findByTestId('users-batch-create'));
    expect(await screen.findByTestId('users-batch-create-dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');

    const row1 = screen.getAllByText('zhang_san')[0]?.closest('tr');
    expect(row1).toBeTruthy();
    if (row1) {
      await user.click(within(row1).getByTestId('user-row-delete'));
      const confirm = await screen.findByTestId('delete-user-confirm');
      expect(within(confirm).getByTestId('delete-user-confirm-cancel')).toHaveFocus();
      await user.click(within(confirm).getByTestId('delete-user-confirm-confirm'));
      await waitFor(() => expect(mockDeleteMutateAsync).toHaveBeenCalledWith(1));
    }
  });

  it('当前页越界时自动修正为最后一页', async () => {
    mockUseUserList.mockReturnValue({
      data: { items: [], total: 10, page: 3, limit: 10, totalPages: 1 },
      isPending: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });

    renderWithApp(<UsersPage />, { route: '/users?page=3&pageSize=10' });

    await waitFor(() => {
      expect(mockUseUserList).toHaveBeenLastCalledWith(
        expect.objectContaining({
          page: 1,
          pageSize: 10,
        })
      );
    });
  });

  it('点击排序表头按 desc -> asc -> desc 切换并重置页码，清除筛选恢复默认排序', async () => {
    const user = userEvent.setup();
    renderWithApp(<UsersPage />, { route: '/users?q=zhang&page=2&user=1' });

    expect(screen.getByTestId('user-drawer')).toHaveAttribute('data-user-id', '1');
    await user.click(screen.getByTestId('user-drawer-close'));
    await waitFor(() => expect(screen.queryByTestId('user-drawer')).not.toBeInTheDocument());

    // 点击「积分」表头：desc -> asc -> desc，且重置 page=1
    await user.click(screen.getByRole('button', { name: '积分' }));
    await waitFor(() =>
      expect(mockUseUserList).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'credits', order: 'desc', page: 1 })
      )
    );
    await user.click(screen.getByRole('button', { name: '积分' }));
    await waitFor(() =>
      expect(mockUseUserList).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'credits', order: 'asc', page: 1 })
      )
    );
    await user.click(screen.getByRole('button', { name: '积分' }));
    await waitFor(() =>
      expect(mockUseUserList).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'credits', order: 'desc', page: 1 })
      )
    );

    // 清除筛选
    await user.click(screen.getByRole('button', { name: '清除筛选' }));
    await waitFor(() =>
      expect(mockUseUserList).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 20,
        sort: 'created_at',
        order: 'desc',
      })
    );
  });

  it('行内充值支持快捷金额、备注与放弃确认，点新建用户后可跳转到新用户抽屉', async () => {
    const user = userEvent.setup();
    mockRechargeMutateAsync.mockResolvedValue({ id: 1, username: 'zhang_san', credits: 1300 });
    mockCreateMutateAsync.mockResolvedValue({ data: { id: 88, username: 'new_user', api_key: 'sk-created-88' } });

    renderWithApp(<UsersPage />, { route: '/users' });

    const row1 = screen.getAllByText('zhang_san')[0]?.closest('tr');
    expect(row1).toBeTruthy();
    if (row1) {
      await user.click(within(row1).getByTestId('user-row-recharge'));
      expect(screen.getByTestId('recharge-amount')).toHaveFocus();
      await user.click(screen.getByTestId('recharge-preset-100'));
      await user.type(screen.getByTestId('recharge-reason'), '测试奖励');
      await user.click(screen.getByTestId('recharge-cancel'));
      const discard = await screen.findByTestId('discard-dialog');
      await user.click(within(discard).getByTestId('discard-dialog-cancel'));
      await user.click(screen.getByTestId('recharge-submit'));
      await waitFor(() =>
        expect(mockRechargeMutateAsync).toHaveBeenCalledWith({
          id: 1,
          body: { amount: 100, reason: '测试奖励' },
        })
      );
    }

    await user.click(screen.getByTestId('users-create'));
    expect(await screen.findByTestId('quick-create-user-dialog')).toBeInTheDocument();
    await user.type(screen.getByTestId('quick-create-username'), 'new_user');
    await user.click(screen.getByTestId('quick-create-submit'));
    await waitFor(() => expect(mockCreateMutateAsync).toHaveBeenCalledTimes(1));
    await user.click(await screen.findByTestId('quick-create-result-view-user'));
    expect(await screen.findByTestId('user-drawer')).toHaveAttribute('data-user-id', '88');
  });
});
