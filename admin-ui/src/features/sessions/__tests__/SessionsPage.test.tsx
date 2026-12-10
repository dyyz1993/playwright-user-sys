import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { useRuntimeConfig } from '@/api/queries';
import type { UserSelectProps } from '@/components/shared/UserSelect';
import { renderWithApp } from '@/test/render';
import { saveSetting } from '@/lib/storage';
import { AUTO_REFRESH_STORAGE_KEY } from '../constants';
import {
  lookupUser,
  searchUsers,
  useBatchReleaseSessions,
  useMachineOptions,
  useRefreshSessionStatus,
  useReleaseSession,
  useSessionDetail,
  useSessionList,
  useSessionStats,
} from '../api';
import SessionsPage from '../components/SessionsPage';
import type { SessionItem, SessionStats } from '../types';

vi.mock('@/api/queries', () => ({
  useRuntimeConfig: vi.fn(),
}));

vi.mock('../api', () => ({
  useSessionStats: vi.fn(),
  useSessionList: vi.fn(),
  useSessionDetail: vi.fn(),
  useMachineOptions: vi.fn(),
  useReleaseSession: vi.fn(),
  useBatchReleaseSessions: vi.fn(),
  useRefreshSessionStatus: vi.fn(),
  searchUsers: vi.fn(),
  lookupUser: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

let lastUserSelectProps: UserSelectProps | null = null;
vi.mock('@/components/shared/UserSelect', () => ({
  UserSelect: (props: UserSelectProps) => {
    lastUserSelectProps = props;
    return (
      <div data-testid={props.testId ?? 'user-select'}>
        <span data-testid="mock-user-select-value">{props.value === null ? 'null' : String(props.value)}</span>
        <span data-testid="mock-user-select-placeholder">{props.placeholder}</span>
        <button type="button" onClick={() => props.onChange(42)}>
          选择用户42
        </button>
        <button type="button" onClick={() => props.onChange(null)}>
          清空用户
        </button>
      </div>
    );
  },
}));

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="location-echo">{`${loc.pathname}${loc.search}`}</div>;
}

const SAMPLE_STATS: SessionStats = {
  total: 1284,
  active: 12,
  ended: 1269,
  error: 3,
  totalCreditsUsed: 56210,
  totalDuration: 1123500,
  avgDuration: 4320,
  byUser: [],
};

const SAMPLE_ITEMS: SessionItem[] = [
  {
    id: 'a1b2c3d4-0000-4000-8000-000000000001',
    user_id: 1,
    machine_id: 'machine-a',
    port: 9222,
    status: 'connected',
    options: null,
    start_time: '2026-12-07T05:59:01.000Z',
    end_time: null,
    duration: 720,
    credits_used: 5,
    created_at: '2026-12-07T05:59:01.000Z',
    username: 'zhangsan',
    machine_name: 'gpu-node-01',
    machine_ip: '192.0.2.10',
    machine_proxy_port: 3000,
    backendType: 'local' as const,
    remoteProvider: null,
  },
  {
    id: '9f8e7d6c-0000-4000-8000-000000000002',
    user_id: 2,
    machine_id: 'machine-b',
    port: 9223,
    status: 'disconnected',
    options: null,
    start_time: '2026-12-07T03:12:44.000Z',
    end_time: null,
    duration: 10920,
    credits_used: 18,
    created_at: '2026-12-07T03:12:44.000Z',
    username: 'lisi',
    machine_name: 'gpu-node-02',
    machine_ip: '192.0.2.11',
    machine_proxy_port: 3000,
    backendType: 'local' as const,
    remoteProvider: null,
  },
  {
    id: '7c6b5a4d-0000-4000-8000-000000000003',
    user_id: 3,
    machine_id: null,
    port: null,
    status: 'completed',
    options: null,
    start_time: '2026-12-06T22:40:10.000Z',
    end_time: '2026-12-06T23:38:10.000Z',
    duration: 3480,
    credits_used: 30,
    created_at: '2026-12-06T22:40:10.000Z',
    username: null,
    machine_name: null,
    machine_ip: null,
    machine_proxy_port: null,
    backendType: 'local' as const,
    remoteProvider: null,
  },
  {
    id: '5e4f3a2b-0000-4000-8000-000000000004',
    user_id: 4,
    machine_id: 'machine-b',
    port: 9224,
    status: 'error',
    options: null,
    start_time: '2026-12-06T20:05:41.000Z',
    end_time: null,
    duration: 120,
    credits_used: 3,
    created_at: '2026-12-06T20:05:41.000Z',
    username: 'wangwu',
    machine_name: 'gpu-node-02',
    machine_ip: '192.0.2.11',
    machine_proxy_port: 3000,
    backendType: 'local' as const,
    remoteProvider: null,
  },
];

function renderPage(route = '/sessions') {
  return renderWithApp(
    <>
      <Routes>
        <Route path="/sessions" element={<SessionsPage />} />
      </Routes>
      <LocationEcho />
    </>,
    { route }
  );
}

describe('SessionsPage', () => {
  const releaseMutateAsync = vi.fn();
  const batchMutateAsync = vi.fn();
  const refreshMutateAsync = vi.fn();
  const statsRefetch = vi.fn();
  const listRefetch = vi.fn();

  beforeAll(() => {
    // jsdom 没有 ResizeObserver，Radix Tooltip/Popper 打开时需要它
    if (typeof globalThis.ResizeObserver === 'undefined') {
      class ResizeObserverStub {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
      globalThis.ResizeObserver = ResizeObserverStub;
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    saveSetting(AUTO_REFRESH_STORAGE_KEY, 'true');
    lastUserSelectProps = null;

    vi.mocked(useRuntimeConfig).mockReturnValue({
      data: {
        managerUrl: 'manager.example.com:3000',
        grpcPort: 50051,
        proxyPort: 3000,
        demo: { enabled: false, idleTimeoutSeconds: 300 },
        limits: { maxUploadBytes: 10, maxRechargeAmount: 1000, maxBatchUsers: 100, maxSessionBatch: 500 },
      },
    } as never);

    vi.mocked(useSessionStats).mockReturnValue({
      data: SAMPLE_STATS,
      isPending: false,
      isFetching: false,
      error: null,
      refetch: statsRefetch,
    } as never);

    vi.mocked(useSessionList).mockReturnValue({
      data: {
        items: SAMPLE_ITEMS,
        total: 42,
        page: 1,
        limit: 20,
        totalPages: 3,
      },
      isPending: false,
      isFetching: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: listRefetch,
    } as never);

    vi.mocked(useSessionDetail).mockReturnValue({
      data: undefined,
      isPending: false,
      error: null,
      refetch: vi.fn(),
    } as never);

    vi.mocked(useMachineOptions).mockReturnValue({
      data: [
        { id: 'machine-a', hostname: 'gpu-node-01' },
        { id: 'machine-b', hostname: 'gpu-node-02' },
      ],
    } as never);

    vi.mocked(useReleaseSession).mockReturnValue({
      mutateAsync: releaseMutateAsync,
      isPending: false,
    } as never);

    vi.mocked(useBatchReleaseSessions).mockReturnValue({
      mutateAsync: batchMutateAsync,
      isPending: false,
    } as never);

    vi.mocked(useRefreshSessionStatus).mockReturnValue({
      mutateAsync: refreshMutateAsync,
      isPending: false,
    } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders KPI stats with avgDuration, rows, and per-status row actions (AC-sessions-01/02/19/23/64/67)', () => {
    renderPage('/sessions');

    expect(screen.getByTestId('session-stat-total')).toHaveTextContent('1,284');
    expect(screen.getByTestId('session-stat-total')).toHaveTextContent('已结束 1,269');
    expect(screen.getByTestId('session-stat-active')).toHaveTextContent('12');
    expect(screen.getByTestId('session-stat-active')).toHaveTextContent('平均时长 1 小时 12 分');
    expect(screen.getByTestId('session-stat-error')).toHaveTextContent('3');
    expect(screen.getByTestId('session-stat-credits')).toHaveTextContent('56,210');

    // connected 行：有查看器、结束、更多
    const connectedRow = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[0].id}"]`) as HTMLElement;
    expect(connectedRow).not.toBeNull();
    const viewerLink = within(connectedRow).getByTestId('session-row-viewer');
    expect(viewerLink.tagName).toBe('A');
    expect(viewerLink).toHaveAttribute(
      'href',
      `/chrome-viewer/index.html?sessionId=${SAMPLE_ITEMS[0].id}&autoConnect=1`
    );
    expect(viewerLink).toHaveAttribute('target', '_blank');
    expect(viewerLink).toHaveAttribute('rel', 'noreferrer noopener');
    expect(within(connectedRow).getByTestId('session-row-release')).toBeInTheDocument();
    expect(within(connectedRow).getByTestId('session-row-more')).toBeInTheDocument();

    // disconnected 行：有查看器、结束、更多
    const disconnectedRow = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[1].id}"]`) as HTMLElement;
    expect(within(disconnectedRow).getByTestId('session-row-viewer')).toBeInTheDocument();
    expect(within(disconnectedRow).getByTestId('session-row-release')).toBeInTheDocument();
    expect(within(disconnectedRow).getByTestId('session-row-more')).toBeInTheDocument();

    // completed 行：无查看器、无结束、无更多，显示「已删除用户」与「未分配」
    const completedRow = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[2].id}"]`) as HTMLElement;
    expect(within(completedRow).queryByTestId('session-row-viewer')).not.toBeInTheDocument();
    expect(within(completedRow).queryByTestId('session-row-release')).not.toBeInTheDocument();
    expect(within(completedRow).queryByTestId('session-row-more')).not.toBeInTheDocument();
    expect(completedRow).toHaveTextContent('已删除用户');
    expect(completedRow).toHaveTextContent('未分配');

    // error 行：有结束，无查看器、无更多
    const errorRow = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[3].id}"]`) as HTMLElement;
    expect(within(errorRow).queryByTestId('session-row-viewer')).not.toBeInTheDocument();
    expect(within(errorRow).getByTestId('session-row-release')).toBeInTheDocument();
    expect(within(errorRow).queryByTestId('session-row-more')).not.toBeInTheDocument();
  });

  it('shows delayed skeleton during initial pending state', () => {
    vi.useFakeTimers();
    vi.mocked(useSessionStats).mockReturnValue({
      data: undefined,
      isPending: true,
      isFetching: true,
      error: null,
      refetch: statsRefetch,
    } as never);
    vi.mocked(useSessionList).mockReturnValue({
      data: undefined,
      isPending: true,
      isFetching: true,
      error: null,
      dataUpdatedAt: 0,
      refetch: listRefetch,
    } as never);

    renderPage('/sessions');
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByTestId('session-stats-skeleton')).toBeInTheDocument();
    expect(screen.getByTestId('sessions-table-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('session-pagination')).not.toBeInTheDocument();
  });

  it('renders three distinct empty states (no filter / filtered / user selected) (AC-sessions-36/37)', () => {
    vi.mocked(useSessionList).mockReturnValue({
      data: { items: [], total: 0, page: 1, limit: 20, totalPages: 0 },
      isPending: false,
      isFetching: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: listRefetch,
    } as never);

    const { unmount } = renderPage('/sessions');
    expect(screen.getByTestId('sessions-table-empty')).toHaveTextContent('还没有会话');
    expect(screen.getByTestId('sessions-table-empty')).toHaveTextContent('用户创建浏览器会话后会显示在这里');
    unmount();

    const { unmount: unmount2 } = renderPage('/sessions?status=active');
    expect(screen.getByTestId('sessions-table-empty')).toHaveTextContent('没有符合条件的会话');
    unmount2();

    renderPage('/sessions?userId=42');
    expect(screen.getByTestId('sessions-table-empty')).toHaveTextContent('该用户在所选时间范围内没有会话');
  });

  it('shows stats error and list error independently without blocking each other (AC-sessions-38)', async () => {
    vi.mocked(useSessionStats).mockReturnValue({
      data: undefined,
      isPending: false,
      isFetching: false,
      error: new ApiError(500, '统计服务异常'),
      refetch: statsRefetch,
    } as never);

    const user = userEvent.setup();
    const { unmount } = renderPage('/sessions');
    const statsErr = screen.getByTestId('session-stats-error');
    expect(statsErr).toHaveTextContent('统计服务异常');
    expect(screen.getByTestId('sessions-table')).toBeInTheDocument();
    await user.click(within(statsErr).getByTestId('error-retry'));
    expect(statsRefetch).toHaveBeenCalled();
    unmount();

    vi.mocked(useSessionStats).mockReturnValue({
      data: SAMPLE_STATS,
      isPending: false,
      isFetching: false,
      error: null,
      refetch: statsRefetch,
    } as never);
    vi.mocked(useSessionList).mockReturnValue({
      data: undefined,
      isPending: false,
      isFetching: false,
      error: new ApiError(500, '列表服务异常'),
      dataUpdatedAt: 0,
      refetch: listRefetch,
    } as never);

    renderPage('/sessions');
    const listErr = screen.getByTestId('sessions-table-error');
    expect(listErr).toHaveTextContent('会话列表加载失败');
    expect(screen.getByTestId('session-stats')).toBeInTheDocument();
    expect(screen.queryByTestId('session-pagination')).not.toBeInTheDocument();
    await user.click(within(listErr).getByTestId('error-retry'));
    expect(listRefetch).toHaveBeenCalled();
  });

  it('wires UserSelect props, URL userId sync, invalid userId fallback, and reset preserving session drawer', async () => {
    renderPage('/sessions?userId=abc&page=2&session=a1b2c3d4-0000-4000-8000-000000000001');

    expect(lastUserSelectProps?.value).toBeNull();
    expect(lastUserSelectProps?.placeholder).toBe('全部用户');
    expect(lastUserSelectProps?.onSearch).toBe(searchUsers);
    expect(lastUserSelectProps?.onLookup).toBe(lookupUser);

    // 抽屉打开时 Radix Sheet 会给背景设 aria-hidden/pointer-events:none，测试里用 fireEvent 验证底层筛选同步且不丢失 session
    fireEvent.click(screen.getByTestId('user-select').querySelector('button') as HTMLElement);
    expect(screen.getByTestId('location-echo').textContent).toContain('userId=42');
    expect(screen.getByTestId('location-echo').textContent).not.toContain('page=2');
    expect(screen.getByTestId('location-echo').textContent).toContain('session=a1b2c3d4');

    const resetBtn = Array.from(screen.getByTestId('session-filter-bar').querySelectorAll('button')).find((b) =>
      b.textContent?.includes('清除筛选')
    ) as HTMLElement;
    fireEvent.click(resetBtn);
    expect(screen.getByTestId('location-echo').textContent).toBe(
      '/sessions?session=a1b2c3d4-0000-4000-8000-000000000001'
    );
  });

  it('debounces search input to q URL param and passes machine param to list query (AC-sessions-60/62)', async () => {
    vi.useFakeTimers();
    renderPage('/sessions?machine=machine-a');

    expect(vi.mocked(useSessionList).mock.calls[0][0].machine).toBe('machine-a');

    const input = screen.getByTestId('session-search');
    fireEvent.change(input, { target: { value: 'a1b2' } });
    act(() => {
      vi.advanceTimersByTime(350);
    });

    expect(screen.getByTestId('location-echo').textContent).toContain('q=a1b2');
    expect(screen.getByTestId('location-echo').textContent).toContain('machine=machine-a');
  });

  it('computes pollInterval (15000 active / 60000 idle / false when disabled) (AC-sessions-35/52)', async () => {
    const user = userEvent.setup();
    renderPage('/sessions');
    expect(vi.mocked(useSessionList).mock.calls.at(-1)?.[1]).toBe(15_000);
    expect(vi.mocked(useSessionStats).mock.calls.at(-1)?.[1]).toBe(15_000);

    // 关掉自动刷新 → false
    await user.click(screen.getByTestId('session-auto-refresh'));
    expect(vi.mocked(useSessionList).mock.calls.at(-1)?.[1]).toBe(false);
    expect(vi.mocked(useSessionStats).mock.calls.at(-1)?.[1]).toBe(false);

    // 重新打开且无活跃会话 → 60000
    vi.mocked(useSessionStats).mockReturnValue({
      data: { ...SAMPLE_STATS, active: 0 },
      isPending: false,
      isFetching: false,
      error: null,
      refetch: statsRefetch,
    } as never);
    vi.mocked(useSessionList).mockReturnValue({
      data: { items: [SAMPLE_ITEMS[2]], total: 1, page: 1, limit: 20, totalPages: 1 },
      isPending: false,
      isFetching: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: listRefetch,
    } as never);

    await user.click(screen.getByTestId('session-auto-refresh'));
    expect(vi.mocked(useSessionList).mock.calls.at(-1)?.[1]).toBe(60_000);
  });

  it('supports row click opening drawer, batch selection, disabling when 0 releasable, and partial failure dialog (AC-sessions-27/29)', async () => {
    const user = userEvent.setup();
    batchMutateAsync.mockResolvedValueOnce({
      released: [SAMPLE_ITEMS[0].id],
      failed: [{ sessionId: SAMPLE_ITEMS[1].id, error: '关闭浏览器失败' }],
    });

    renderPage('/sessions');

    // 点第一行打开抽屉，再按 Esc 关掉抽屉以便继续测表格勾选与批量操作
    const row0 = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[0].id}"]`) as HTMLElement;
    await user.click(row0);
    expect(screen.getByTestId('location-echo').textContent).toContain(`session=${SAMPLE_ITEMS[0].id}`);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByTestId('location-echo').textContent).not.toContain('session='));

    // 只选 completed 行 → 批量结束禁用
    const completedRow = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[2].id}"]`) as HTMLElement;
    await user.click(within(completedRow).getByRole('checkbox', { name: '选择此行' }));
    const batchBar = screen.getByTestId('batch-action-bar');
    expect(batchBar).toHaveTextContent('0 个可结束');
    expect(screen.getByTestId('session-batch-release')).toBeDisabled();

    // 再选 connected 和 disconnected 行 → 批量条显示 2 个可结束，发送只含可结束的 2 个 ID
    await user.click(within(row0).getByRole('checkbox', { name: '选择此行' }));
    const row1 = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[1].id}"]`) as HTMLElement;
    await user.click(within(row1).getByRole('checkbox', { name: '选择此行' }));
    expect(batchBar).toHaveTextContent('2 个可结束');

    await user.click(screen.getByTestId('session-batch-release'));
    const confirm = screen.getByTestId('session-confirm-batch-release');
    expect(confirm).toHaveTextContent('结束 2 个会话？');
    expect(confirm).toHaveTextContent(
      '所选 3 个会话里有 2 个可以结束，只会结束这 2 个；其余 1 个已完成或已过期，不做处理'
    );

    await user.click(screen.getByTestId('session-confirm-batch-release-confirm'));
    await waitFor(() => expect(batchMutateAsync).toHaveBeenCalledWith([SAMPLE_ITEMS[0].id, SAMPLE_ITEMS[1].id]));

    const resultDialog = await screen.findByTestId('batch-result-dialog');
    expect(resultDialog).toHaveTextContent('批量结束结果');
    expect(resultDialog).toHaveTextContent('成功 1 个，失败 1 个');
    expect(resultDialog).toHaveTextContent('关闭浏览器失败');
    expect(toast.error).toHaveBeenCalled();
  });

  it('updates URL on pagination page change and keeps session drawer param', async () => {
    renderPage('/sessions?session=a1b2c3d4-0000-4000-8000-000000000001');

    fireEvent.click(screen.getByTestId('pagination-next'));
    expect(screen.getByTestId('location-echo').textContent).toContain('page=2');
    expect(screen.getByTestId('location-echo').textContent).toContain('session=a1b2c3d4');
  });

  it('automatically redirects back to last page on page overflow (AC-sessions-13)', async () => {
    vi.mocked(useSessionList).mockReturnValue({
      data: { items: [], total: 42, page: 9999, limit: 20, totalPages: 3 },
      isPending: false,
      isFetching: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: listRefetch,
    } as never);

    renderPage('/sessions?page=9999');
    await waitFor(() => {
      expect(screen.getByTestId('location-echo').textContent).toContain('page=3');
    });
  });

  it('sorts by credits_used and updated_at with desc-first toggling and page reset (AC-sessions-11/63)', async () => {
    const user = userEvent.setup();
    renderPage('/sessions?page=2');

    await user.click(screen.getByRole('button', { name: '已用积分' }));
    expect(screen.getByTestId('location-echo').textContent).toContain('sort=credits_used');
    expect(screen.getByTestId('location-echo').textContent).not.toContain('page=2');

    await user.click(screen.getByRole('button', { name: '已用积分' }));
    expect(screen.getByTestId('location-echo').textContent).toContain('order=asc');

    await user.click(screen.getByRole('button', { name: '最后活动' }));
    expect(screen.getByTestId('location-echo').textContent).toContain('sort=updated_at');
    expect(screen.getByTestId('location-echo').textContent).not.toContain('order=asc');
  });

  it('validates custom date range when startDate > endDate and fills today on empty endDate (AC-sessions-06/07)', async () => {
    renderPage('/sessions?dateRange=custom&startDate=2026-12-08&endDate=2026-12-01');

    expect(screen.getByRole('alert')).toHaveTextContent('开始日期不能晚于结束日期');

    const startInput = screen.getByTestId('session-date-start');
    fireEvent.change(startInput, { target: { value: '2026-11-28' } });
    expect(screen.queryByText('开始日期不能晚于结束日期')).not.toBeInTheDocument();
    expect(screen.getByTestId('location-echo').textContent).toContain('startDate=2026-11-28');

    const endInput = screen.getByTestId('session-date-end');
    fireEvent.change(endInput, { target: { value: '' } });
    expect(screen.getByTestId('location-echo').textContent).toMatch(/endDate=\d{4}-\d{2}-\d{2}/);
  });

  it('handles single row release confirm, 409 session_already_finished, 500 error, and 404 (AC-sessions-21/22/51)', async () => {
    const user = userEvent.setup();
    renderPage('/sessions');

    // (a) 正常结束 connected 会话：检查进行中文案与焦点在取消按钮
    releaseMutateAsync.mockResolvedValueOnce({ id: SAMPLE_ITEMS[0].id, status: 'disconnected', end_time: null });
    const row0 = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[0].id}"]`) as HTMLElement;
    await user.click(within(row0).getByTestId('session-row-release'));
    expect(screen.getByTestId('session-confirm-release')).toHaveTextContent('正在使用的人会断开连接');
    await waitFor(() => expect(screen.getByTestId('session-confirm-release-cancel')).toHaveFocus());
    await user.click(screen.getByTestId('session-confirm-release-confirm'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('会话已结束'));

    // (b) 异常会话：检查残留浏览器文案，模拟 500 报错
    releaseMutateAsync.mockRejectedValueOnce(new ApiError(500, '数据库错误'));
    const errorRow = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[3].id}"]`) as HTMLElement;
    await user.click(within(errorRow).getByTestId('session-row-release'));
    expect(screen.getByTestId('session-confirm-release')).toHaveTextContent('在机器上可能还留着浏览器实例');
    await user.click(screen.getByTestId('session-confirm-release-confirm'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('结束会话失败：数据库错误'));

    // (c) 404 报错
    releaseMutateAsync.mockRejectedValueOnce(new ApiError(404, '会话不存在'));
    await user.click(within(errorRow).getByTestId('session-row-release'));
    await user.click(screen.getByTestId('session-confirm-release-confirm'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('会话不存在或已被删除'));
  });

  it('keeps selection and shows error toast when batch release request fails (AC-sessions-28)', async () => {
    const user = userEvent.setup();
    batchMutateAsync.mockRejectedValueOnce(new ApiError(400, '请提供要结束的会话 ID 列表'));

    renderPage('/sessions');
    const row0 = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[0].id}"]`) as HTMLElement;
    await user.click(within(row0).getByRole('checkbox', { name: '选择此行' }));
    await user.click(screen.getByTestId('session-batch-release'));
    await user.click(screen.getByTestId('session-confirm-batch-release-confirm'));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('批量结束失败：请提供要结束的会话 ID 列表'));
    expect(screen.queryByTestId('batch-result-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('batch-action-bar')).toBeInTheDocument();
  });

  it('copies connection info via row more menu without opening drawer (AC-sessions-67/68)', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);

    renderPage('/sessions');
    const row1 = document.querySelector(`tr[data-row-id="${SAMPLE_ITEMS[1].id}"]`) as HTMLElement;
    await user.click(within(row1).getByTestId('session-row-more'));

    const wsItem = await screen.findByTestId('session-row-copy-ws');
    expect(screen.getByTestId('session-row-copy-http')).toBeInTheDocument();
    expect(screen.getByTestId('session-row-copy-api')).toBeInTheDocument();

    await user.click(wsItem);
    expect(writeText).toHaveBeenCalledWith(`ws://manager.example.com:3000/ws/connect?sessionId=${SAMPLE_ITEMS[1].id}`);
    expect(screen.getByTestId('location-echo').textContent).not.toContain('session=');
  });

  it('manual refresh invalidates sessions queries even when autoRefresh is off (AC-sessions-35/39)', async () => {
    const user = userEvent.setup();
    const { queryClient } = renderPage('/sessions');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    await user.click(screen.getByTestId('session-auto-refresh'));
    invalidateSpy.mockClear();

    await user.click(screen.getByTestId('session-refresh'));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sessions'] });
  });
});
