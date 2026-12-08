import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { renderWithApp } from '@/test/render';
import { UserDetailDrawer } from '../components/UserDetailDrawer';

const mockUseUserDetail = vi.fn();
const mockUseUserSessionStats = vi.fn();
const mockUseUserSessionList = vi.fn();
const mockUseUserLogList = vi.fn();
const mockRevealMutateAsync = vi.fn();
const mockResetKeyMutateAsync = vi.fn();
const mockDeleteMutateAsync = vi.fn();

vi.mock('../api', () => ({
  useUserDetail: (...args: unknown[]) => mockUseUserDetail(...args),
  useUserSessionStats: (...args: unknown[]) => mockUseUserSessionStats(...args),
  useUserSessionList: (...args: unknown[]) => mockUseUserSessionList(...args),
  useUserLogList: (...args: unknown[]) => mockUseUserLogList(...args),
  useRevealUserApiKey: () => ({ mutateAsync: mockRevealMutateAsync, isPending: false }),
  useResetUserApiKey: () => ({ mutateAsync: mockResetKeyMutateAsync, isPending: false }),
  useDeleteUser: () => ({ mutateAsync: mockDeleteMutateAsync, isPending: false }),
}));

const sampleDetail = {
  id: 12,
  username: 'zhang_san',
  email: 'zhang@example.com',
  role: 'user',
  status: 'active',
  credits: 1200,
  webhook_url: 'https://hook.example.com/u12',
  created_at: '2026-12-01T10:00:00.000Z',
};

describe('UserDetailDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseUserDetail.mockReturnValue({
      data: sampleDetail,
      isPending: false,
      error: null,
      refetch: vi.fn(),
    });
    mockUseUserSessionStats.mockReturnValue({
      data: { total_sessions: 34, total_duration: 43380, total_credits_used: 1200 },
      isPending: false,
      error: null,
      refetch: vi.fn(),
    });
    mockUseUserSessionList.mockImplementation((_id: number, page: number) => ({
      data:
        page === 1
          ? {
              items: [
                {
                  id: 'sess-1',
                  user_id: 12,
                  machine_id: 'machine-a',
                  port: 9222,
                  status: 'connected',
                  options: null,
                  start_time: '2026-12-07T10:18:22.000Z',
                  end_time: null,
                  duration: 180,
                  credits_used: 12,
                  created_at: '2026-12-07T10:18:22.000Z',
                },
              ],
              total: 2,
              page: 1,
              limit: 5,
              totalPages: 2,
            }
          : {
              items: [
                {
                  id: 'sess-2',
                  user_id: 12,
                  machine_id: 'machine-b',
                  port: 9223,
                  status: 'completed',
                  options: null,
                  start_time: '2026-12-07T09:50:03.000Z',
                  end_time: '2026-12-07T09:50:11.000Z',
                  duration: 8,
                  credits_used: 2,
                  created_at: '2026-12-07T09:50:03.000Z',
                },
              ],
              total: 2,
              page: 2,
              limit: 5,
              totalPages: 2,
            },
      isPending: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    }));
    mockUseUserLogList.mockImplementation((_id: number, _page: number, enabled: boolean) => ({
      data: enabled
        ? {
            items: [
              {
                id: 101,
                admin_id: 1,
                action: 'update_user',
                details: { note: '<img src=x onerror=alert(1)>' },
                target_user_id: 12,
                created_at: '2026-12-07T10:00:00.000Z',
                updated_at: '2026-12-07T10:00:00.000Z',
              },
            ],
            total: 1,
            page: 1,
            limit: 10,
            totalPages: 1,
          }
        : undefined,
      isPending: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    }));
  });

  it('非法 user 参数（zz / 0 / -1）不打开抽屉', () => {
    for (const route of ['/users?user=zz', '/users?user=0', '/users?user=-1']) {
      const view = renderWithApp(<UserDetailDrawer onEdit={vi.fn()} onRecharge={vi.fn()} onRefreshList={vi.fn()} />, {
        route,
      });
      expect(screen.queryByTestId('user-drawer')).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('打开抽屉展示统计数值，未点显示不取 Key，未切日志不请求日志，支持加载更多与 XSS 安全渲染', async () => {
    const user = userEvent.setup();
    mockRevealMutateAsync.mockResolvedValue('sk-real-secret-key-9876');

    renderWithApp(<UserDetailDrawer onEdit={vi.fn()} onRecharge={vi.fn()} onRefreshList={vi.fn()} />, {
      route: '/users?user=12',
    });

    expect(screen.getByTestId('user-drawer')).toHaveAttribute('data-user-id', '12');
    expect(screen.getByTestId('user-drawer-stat-sessions')).toHaveTextContent('34');
    expect(screen.getByTestId('user-drawer-stat-duration')).toHaveTextContent('12 小时 3 分');
    expect(screen.getByTestId('user-drawer-stat-credits')).toHaveTextContent('1,200');
    expect(mockRevealMutateAsync).not.toHaveBeenCalled();
    expect(mockUseUserLogList).not.toHaveBeenCalled();

    // Key 流程：未取回 -> 显示（发请求）-> 隐藏 -> 再显示（不重复发请求）
    const keyInput = screen.getByTestId('user-drawer-key') as HTMLInputElement;
    expect(keyInput.value).toBe('••••••••••••••••');

    await user.click(screen.getByTestId('user-drawer-key-show'));
    await waitFor(() => expect(mockRevealMutateAsync).toHaveBeenCalledTimes(1));
    expect((screen.getByTestId('user-drawer-key') as HTMLInputElement).value).toBe('sk-real-secret-key-9876');

    await user.click(screen.getByTestId('user-drawer-key-hide'));
    expect((screen.getByTestId('user-drawer-key') as HTMLInputElement).value).toBe('sk-r…9876');
    expect(screen.getByTestId('user-drawer-key-copy')).toBeInTheDocument();

    await user.click(screen.getByTestId('user-drawer-key-show'));
    expect((screen.getByTestId('user-drawer-key') as HTMLInputElement).value).toBe('sk-real-secret-key-9876');
    expect(mockRevealMutateAsync).toHaveBeenCalledTimes(1);

    // 会话加载更多为追加
    expect(screen.getAllByTestId('user-drawer-session-row')).toHaveLength(1);
    await user.click(screen.getByTestId('user-drawer-load-more'));
    expect(screen.getAllByTestId('user-drawer-session-row')).toHaveLength(2);
    expect(screen.getByText('已显示全部 2 条')).toBeInTheDocument();

    // 切换到操作日志才启用请求，且 details 纯文本渲染不产生 img 元素
    await user.click(screen.getByTestId('user-drawer-tab-logs'));
    expect(mockUseUserLogList).toHaveBeenLastCalledWith(12, 1, true);
    const logRow = await screen.findByTestId('user-drawer-log-row');
    await user.click(logRow);
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('api_key 为 null 时显示无 Key 提示，统计失败仅局部错误态，404 显示用户不存在', async () => {
    const user = userEvent.setup();
    mockRevealMutateAsync.mockResolvedValue(null);
    mockUseUserSessionStats.mockReturnValue({
      data: undefined,
      isPending: false,
      error: new ApiError(500, '统计失败'),
      refetch: vi.fn(),
    });

    renderWithApp(<UserDetailDrawer onEdit={vi.fn()} onRecharge={vi.fn()} onRefreshList={vi.fn()} />, {
      route: '/users?user=12',
    });

    expect(screen.getByTestId('user-drawer-stats-error')).toHaveTextContent('使用统计加载失败');
    await user.click(screen.getByTestId('user-drawer-key-show'));
    await waitFor(() => {
      expect((screen.getByTestId('user-drawer-key') as HTMLInputElement).value).toBe('该用户还没有 API Key');
    });
  });

  it('404 时显示用户不存在与返回列表/刷新列表按钮', () => {
    mockUseUserDetail.mockReturnValue({
      data: undefined,
      isPending: false,
      error: new ApiError(404, '用户不存在'),
      refetch: vi.fn(),
    });

    renderWithApp(<UserDetailDrawer onEdit={vi.fn()} onRecharge={vi.fn()} onRefreshList={vi.fn()} />, {
      route: '/users?user=9999',
    });

    expect(screen.getByTestId('user-drawer-error')).toHaveTextContent('用户不存在或已被删除');
    expect(screen.getByTestId('user-drawer-close')).toHaveTextContent('返回列表');
  });

  it('重置 API Key 与删除确认框打开时焦点在取消，重置后展示新 Key 并更新掩码', async () => {
    const user = userEvent.setup();
    mockResetKeyMutateAsync.mockResolvedValue({ data: { id: 12, api_key: 'sk-brand-new-key-4321' } });
    mockDeleteMutateAsync.mockResolvedValue({ success: true });

    renderWithApp(<UserDetailDrawer onEdit={vi.fn()} onRecharge={vi.fn()} onRefreshList={vi.fn()} />, {
      route: '/users?user=12',
    });

    await user.click(screen.getByTestId('user-drawer-reset-key'));
    const resetConfirm = await screen.findByTestId('reset-key-confirm');
    expect(within(resetConfirm).getByTestId('reset-key-confirm-cancel')).toHaveFocus();
    await user.click(within(resetConfirm).getByTestId('reset-key-confirm-confirm'));

    const revealDialog = await screen.findByTestId('api-key-reveal-dialog');
    expect(within(revealDialog).getByTestId('api-key-reveal-key')).toHaveTextContent('sk-brand-new-key-4321');
    await user.click(within(revealDialog).getByTestId('api-key-reveal-close'));
    expect((screen.getByTestId('user-drawer-key') as HTMLInputElement).value).toBe('sk-b…4321');

    // 删除确认框焦点在取消
    await user.click(screen.getByTestId('user-drawer-delete'));
    const delConfirm = await screen.findByTestId('delete-user-confirm');
    expect(within(delConfirm).getByTestId('delete-user-confirm-cancel')).toHaveFocus();
  });
});
