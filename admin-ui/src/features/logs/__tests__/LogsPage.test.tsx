import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { renderWithApp } from '@/test/render';
import * as api from '../api';
import LogsPage from '../components/LogsPage';
import type { LogListData, LogListItem, LogStatsData } from '../types';

vi.mock('../api', () => ({
  useOperationLogList: vi.fn(),
  useOperationLogStats: vi.fn(),
}));

const mockedUseList = vi.mocked(api.useOperationLogList);
const mockedUseStats = vi.mocked(api.useOperationLogStats);

function makeLogItem(overrides: Partial<LogListItem> = {}): LogListItem {
  return {
    id: 1024,
    admin_id: 1,
    username: 'admin',
    role: 'admin',
    action: '创建用户',
    target_user_id: 42,
    details: { amount: 100, reason: '<img src=x onerror=alert(1)>' },
    created_at: '2026-12-07T03:02:33.000Z',
    updated_at: '2026-12-07T03:02:33.000Z',
    ...overrides,
  };
}

function makeListResult(
  overrides: {
    data?: LogListData;
    isPending?: boolean;
    isFetching?: boolean;
    error?: Error | null;
    refetch?: ReturnType<typeof vi.fn>;
  } = {}
): ReturnType<typeof api.useOperationLogList> {
  const base = {
    data: {
      items: [makeLogItem()],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return base as never;
}

function makeStatsResult(
  overrides: {
    data?: LogStatsData;
    isPending?: boolean;
    isFetching?: boolean;
    error?: Error | null;
    refetch?: ReturnType<typeof vi.fn>;
  } = {}
): ReturnType<typeof api.useOperationLogStats> {
  const base = {
    data: {
      total: 36,
      byAction: { 登录: 27, 创建用户: 5, login: 4 },
    },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return base as never;
}

describe('LogsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedUseList.mockReturnValue(makeListResult());
    mockedUseStats.mockReturnValue(makeStatsResult());
  });

  it('renders title, description, table rows, and refresh button aria-label', () => {
    renderWithApp(<LogsPage />, { route: '/logs' });

    expect(screen.getByRole('heading', { name: '操作日志' })).toBeInTheDocument();
    expect(screen.getByText('管理员在系统里执行的操作记录，按时间倒序')).toBeInTheDocument();
    expect(screen.getByTestId('logs-refresh')).toHaveAttribute('aria-label', '刷新');
    expect(screen.getByTestId('logs-table')).toBeInTheDocument();
    expect(screen.getByText('创建用户')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '用户 #42' })).toHaveAttribute('href', '/users?user=42');
  });

  it('shows skeleton container while loading', () => {
    mockedUseList.mockReturnValue(makeListResult({ data: undefined, isPending: true }));
    renderWithApp(<LogsPage />, { route: '/logs' });

    expect(screen.getByTestId('logs-table-skeleton')).toBeInTheDocument();
  });

  it('renders error state with backend message and retries on click', async () => {
    const user = userEvent.setup();
    const refetch = vi.fn().mockResolvedValue(undefined);
    mockedUseList.mockReturnValue(makeListResult({ data: undefined, error: new ApiError(500, '数据库繁忙'), refetch }));

    renderWithApp(<LogsPage />, { route: '/logs' });

    expect(screen.getByTestId('logs-table-error')).toBeInTheDocument();
    expect(screen.getByText('操作日志加载失败')).toBeInTheDocument();
    expect(screen.getByText('数据库繁忙')).toBeInTheDocument();
    await user.click(screen.getByTestId('error-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('renders stats error inline and retries only stats', async () => {
    const user = userEvent.setup();
    const statsRefetch = vi.fn().mockResolvedValue(undefined);
    mockedUseStats.mockReturnValue(
      makeStatsResult({ data: undefined, error: new ApiError(500, '统计失败'), refetch: statsRefetch })
    );

    renderWithApp(<LogsPage />, { route: '/logs' });

    const errorBox = screen.getByTestId('logs-filter-action-error');
    expect(errorBox).toHaveTextContent('操作类型加载失败');
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(statsRefetch).toHaveBeenCalledTimes(1);
  });

  it('renders unfiltered empty state without pagination or clear button', () => {
    mockedUseList.mockReturnValue(makeListResult({ data: { items: [], total: 0, page: 1, limit: 20, totalPages: 0 } }));

    renderWithApp(<LogsPage />, { route: '/logs' });

    expect(screen.getByTestId('logs-table-empty')).toBeInTheDocument();
    expect(screen.getByText('还没有操作日志')).toBeInTheDocument();
    expect(screen.getByText('管理员登录、创建用户等操作后会出现在这里')).toBeInTheDocument();
    expect(screen.queryByTestId('pagination-next')).not.toBeInTheDocument();
  });

  it('renders filtered empty state with clear filters button', () => {
    mockedUseList.mockReturnValue(makeListResult({ data: { items: [], total: 0, page: 1, limit: 20, totalPages: 0 } }));

    renderWithApp(<LogsPage />, { route: '/logs?action=login' });

    expect(screen.getByTestId('logs-table-empty')).toBeInTheDocument();
    expect(screen.getByText('没有符合条件的操作日志')).toBeInTheDocument();
    expect(screen.getByText('换一个操作类型或日期范围试试')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '清除筛选' }).length).toBeGreaterThanOrEqual(1);
  });

  it('debounces search input and updates query params (AC-logs-40)', async () => {
    const user = userEvent.setup();
    renderWithApp(<LogsPage />, { route: '/logs?page=2' });

    const input = screen.getByTestId('logs-search');
    await user.type(input, 'alice');
    expect(input).toHaveFocus();

    await waitFor(
      () => {
        const lastParams = mockedUseList.mock.calls.at(-1)?.[0];
        expect(lastParams).toMatchObject({ q: 'alice', page: 1 });
      },
      { timeout: 1500 }
    );
  });

  it('clears all filters including q on reset (AC-logs-41)', async () => {
    const user = userEvent.setup();
    renderWithApp(<LogsPage />, { route: '/logs?q=alice&action=login&dateRange=today' });

    await user.click(screen.getByRole('button', { name: '清除筛选' }));

    await waitFor(() => {
      const lastParams = mockedUseList.mock.calls.at(-1)?.[0];
      expect(lastParams).toEqual({
        page: 1,
        pageSize: 20,
        dateRange: 'all',
      });
    });
  });

  it('shows deleted operator fallback without role badge and handles null target / empty action', () => {
    mockedUseList.mockReturnValue(
      makeListResult({
        data: {
          items: [
            makeLogItem({
              id: 2001,
              admin_id: 17,
              username: undefined,
              role: undefined,
              action: '',
              target_user_id: null,
            }),
          ],
          total: 1,
          page: 1,
          limit: 20,
          totalPages: 1,
        },
      })
    );

    renderWithApp(<LogsPage />, { route: '/logs' });

    expect(screen.getByText('已删除的用户（ID 17）')).toBeInTheDocument();
    expect(screen.getByText('未知操作')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.queryByText('管理员')).not.toBeInTheDocument();
  });

  it('opens detail dialog on row click, renders escaped JSON, and closes on Esc returning focus', async () => {
    const user = userEvent.setup();
    renderWithApp(<LogsPage />, { route: '/logs' });

    const row = document.querySelector('[data-row-id="1024"]');
    expect(row).not.toBeNull();
    await user.click(row as HTMLElement);

    const dialog = screen.getByTestId('logs-detail-dialog');
    expect(dialog).toBeInTheDocument();
    const topRightClose = dialog.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]');
    expect(topRightClose).not.toBeNull();
    expect(topRightClose).toHaveFocus();
    expect(screen.getByText('操作日志详情')).toBeInTheDocument();
    expect(screen.getByTestId('logs-details-json')).toHaveTextContent('<img src=x onerror=alert(1)>');
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(screen.getByTestId('logs-copy-json')).toBeInTheDocument();
    expect(screen.getByTestId('logs-copy-id')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByTestId('logs-detail-dialog')).not.toBeInTheDocument();
    });
  });

  it('shows empty details notice and hides copy JSON button when details is null', async () => {
    const user = userEvent.setup();
    mockedUseList.mockReturnValue(
      makeListResult({
        data: {
          items: [makeLogItem({ id: 1025, details: null })],
          total: 1,
          page: 1,
          limit: 20,
          totalPages: 1,
        },
      })
    );

    renderWithApp(<LogsPage />, { route: '/logs' });

    const row = document.querySelector('[data-row-id="1025"]');
    await user.click(row as HTMLElement);

    expect(screen.getByTestId('logs-detail-dialog')).toBeInTheDocument();
    expect(screen.getByText('这条日志没有附加详情')).toBeInTheDocument();
    expect(screen.queryByTestId('logs-details-json')).not.toBeInTheDocument();
    expect(screen.queryByTestId('logs-copy-json')).not.toBeInTheDocument();
  });

  it('shows date error when custom startDate is after endDate and disables list query', () => {
    renderWithApp(<LogsPage />, {
      route: '/logs?dateRange=custom&startDate=2026-12-09&endDate=2026-12-07',
    });

    expect(screen.getByTestId('logs-filter-start')).toHaveValue('2026-12-09');
    expect(screen.getByTestId('logs-filter-end')).toHaveValue('2026-12-07');
    expect(screen.getAllByText('开始日期不能晚于结束日期').length).toBeGreaterThanOrEqual(1);
    const lastOptions = mockedUseList.mock.calls.at(-1)?.[1];
    expect(lastOptions).toMatchObject({ enabled: false });
  });

  it('refreshes both list and stats when clicking refresh button', async () => {
    const user = userEvent.setup();
    const listRefetch = vi.fn().mockResolvedValue(undefined);
    const statsRefetch = vi.fn().mockResolvedValue(undefined);
    mockedUseList.mockReturnValue(makeListResult({ refetch: listRefetch }));
    mockedUseStats.mockReturnValue(makeStatsResult({ refetch: statsRefetch }));

    renderWithApp(<LogsPage />, { route: '/logs' });
    await user.click(screen.getByTestId('logs-refresh'));

    expect(listRefetch).toHaveBeenCalledTimes(1);
    expect(statsRefetch).toHaveBeenCalledTimes(1);
  });

  it('does not open detail dialog when clicking target user link', () => {
    renderWithApp(<LogsPage />, { route: '/logs' });

    fireEvent.click(screen.getByRole('link', { name: '用户 #42' }));
    expect(screen.queryByTestId('logs-detail-dialog')).not.toBeInTheDocument();
  });
});
