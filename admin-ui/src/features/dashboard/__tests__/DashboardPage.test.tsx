import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { useCurrentUser } from '@/api/queries';
import { RequireAdmin, RequireAuth } from '@/features/auth';
import { renderWithApp } from '@/test/render';
import {
  lookupUser,
  searchUsers,
  useDashboardMachines,
  useDashboardStats,
  useMachineHealthCheck,
  useQuickCreateUser,
  useQuickRecharge,
  useRecentSessions,
  useRestartMachine,
} from '../api';
import DashboardPage from '../components/DashboardPage';
import type { DashboardMachine, DashboardStats, RecentSession } from '../types';

vi.mock('../api', () => ({
  useDashboardStats: vi.fn(),
  useRecentSessions: vi.fn(),
  useDashboardMachines: vi.fn(),
  useQuickCreateUser: vi.fn(),
  useQuickRecharge: vi.fn(),
  useRestartMachine: vi.fn(),
  useMachineHealthCheck: vi.fn(),
  searchUsers: vi.fn(),
  lookupUser: vi.fn(),
}));

vi.mock('@/api/queries', () => ({
  useCurrentUser: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

const MOCK_STATS: DashboardStats = {
  activeSessions: 4,
  totalSessions: 14,
  onlineMachines: 3,
  totalMachines: 4,
  totalUsers: 10,
  activeUsers: 8,
  newUsers: 1,
  usedCredits: 18840,
  totalCredits: 120000,
};

const MOCK_SESSIONS: RecentSession[] = [
  {
    id: '550e8400-e29b-41d4-a716-446655440001',
    user_id: 1,
    machine_id: 'gpu-node-02',
    port: 9222,
    status: 'created',
    options: null,
    start_time: '2026-12-07T11:19:55.000Z',
    end_time: null,
    duration: 0,
    credits_used: 0,
    created_at: '2026-12-07T11:19:55.000Z',
    username: 'zhang-wei',
    machine_name: 'gpu-node-02',
    machine_ip: '192.0.2.12',
    machine_proxy_port: 8080,
    backendType: 'local' as const,
    remoteProvider: null,
  },
  {
    id: '7e4b9a10-e29b-41d4-a716-446655440002',
    user_id: 1,
    machine_id: 'gpu-node-01',
    port: 9223,
    status: 'connected',
    options: null,
    start_time: '2026-12-07T11:18:40.000Z',
    end_time: null,
    duration: 180,
    credits_used: 12,
    created_at: '2026-12-07T11:18:40.000Z',
    username: 'zhang-wei',
    machine_name: 'gpu-node-01',
    machine_ip: '192.0.2.11',
    machine_proxy_port: 8080,
    backendType: 'local' as const,
    remoteProvider: null,
  },
  {
    id: '2b7f4c9a-e29b-41d4-a716-446655440003',
    user_id: 2,
    machine_id: 'gpu-node-01',
    port: 9224,
    status: 'disconnected',
    options: null,
    start_time: '2026-12-07T09:41:02.000Z',
    end_time: null,
    duration: 5940,
    credits_used: 204,
    created_at: '2026-12-07T09:41:02.000Z',
    username: 'bot-ops-01',
    machine_name: null,
    machine_ip: null,
    machine_proxy_port: null,
    backendType: 'local' as const,
    remoteProvider: null,
  },
  {
    id: '64a8f3c7-e29b-41d4-a716-446655440004',
    user_id: 3,
    machine_id: 'gpu-node-02',
    port: null,
    status: 'completed',
    options: null,
    start_time: '2026-12-06T16:20:11.000Z',
    end_time: '2026-12-06T17:02:11.000Z',
    duration: 2520,
    credits_used: 47,
    created_at: '2026-12-06T16:20:11.000Z',
    username: 'li-na',
    machine_name: 'gpu-node-02',
    machine_ip: '192.0.2.12',
    machine_proxy_port: 8080,
    backendType: 'local' as const,
    remoteProvider: null,
  },
  {
    id: '9d1e72b4-e29b-41d4-a716-446655440005',
    user_id: 4,
    machine_id: 'gpu-node-02',
    port: null,
    status: 'error',
    options: null,
    start_time: '2026-12-06T14:05:33.000Z',
    end_time: null,
    duration: 180,
    credits_used: 0,
    created_at: '2026-12-06T14:05:33.000Z',
    username: 'wang-fang',
    machine_name: 'gpu-node-02',
    machine_ip: '192.0.2.12',
    machine_proxy_port: 8080,
    backendType: 'local' as const,
    remoteProvider: null,
  },
  {
    id: 'f38a5c60-e29b-41d4-a716-446655440006',
    user_id: 5,
    machine_id: 'gpu-node-01',
    port: null,
    status: 'expired',
    options: null,
    start_time: '2026-12-05T22:10:00.000Z',
    end_time: null,
    duration: 1800,
    credits_used: 36,
    created_at: '2026-12-05T22:10:00.000Z',
    username: 'qa-team',
    machine_name: 'gpu-node-01',
    machine_ip: '192.0.2.11',
    machine_proxy_port: 8080,
    backendType: 'local' as const,
    remoteProvider: null,
  },
];

const MOCK_MACHINES: DashboardMachine[] = [
  {
    id: 'gpu-node-01',
    hostname: 'gpu-node-01',
    ip: '192.0.2.11',
    grpcPort: 50051,
    proxyPort: 8080,
    cpuUsage: 32,
    memoryUsage: 41,
    diskUsage: 12,
    instanceCount: 3,
    maxInstances: 10,
    status: 'online',
    lastSeen: '2026-12-07T11:20:00.000Z',
    activeSessions: 3,
    healthStatus: 'healthy',
    backendType: 'local' as const,
    schedulingTier: 'primary' as const,
    remoteProviders: null,
  },
  {
    id: 'gpu-node-02',
    hostname: 'gpu-node-02',
    ip: '192.0.2.12',
    grpcPort: 50051,
    proxyPort: 8080,
    cpuUsage: 91,
    memoryUsage: 65,
    diskUsage: 45,
    instanceCount: 5,
    maxInstances: 0,
    status: 'busy',
    lastSeen: '2026-12-07T11:20:00.000Z',
    activeSessions: 5,
    healthStatus: 'warning',
    backendType: 'local' as const,
    schedulingTier: 'primary' as const,
    remoteProviders: null,
  },
  {
    id: 'edge-node-01',
    hostname: 'edge-node-01',
    ip: '198.51.100.21',
    grpcPort: 50051,
    proxyPort: 8080,
    cpuUsage: 0,
    memoryUsage: 0,
    diskUsage: 0,
    instanceCount: 0,
    maxInstances: 5,
    status: 'offline',
    lastSeen: null,
    activeSessions: 0,
    healthStatus: 'offline',
    backendType: 'local' as const,
    schedulingTier: 'primary' as const,
    remoteProviders: null,
  },
  {
    id: 'edge-node-02',
    hostname: 'edge-node-02',
    ip: '198.51.100.22',
    grpcPort: 50051,
    proxyPort: 8080,
    cpuUsage: 0,
    memoryUsage: 0,
    diskUsage: 0,
    instanceCount: 0,
    maxInstances: 0,
    status: 'offline',
    // 这台在 beforeEach 里会被换成「2 分钟前」，断言相对时间
    lastSeen: null,
    activeSessions: 0,
    healthStatus: 'offline',
    backendType: 'local' as const,
    schedulingTier: 'primary' as const,
    remoteProviders: null,
  },
];

/** 离线机器 edge-node-02 的最后在线时间：每次取「2 分钟前」，避免模块加载与用例执行之间隔太久让相对时间漂移 */
function machinesWithRecentLastSeen(): DashboardMachine[] {
  const twoMinutesAgo = new Date(Date.now() - 2 * 60_000).toISOString();
  return MOCK_MACHINES.map((machine) =>
    machine.id === 'edge-node-02' ? { ...machine, lastSeen: twoMinutesAgo } : machine
  );
}

function LocationEcho() {
  const location = useLocation();
  return <div data-testid="location-echo">{`${location.pathname}${location.search}`}</div>;
}

function renderDashboard() {
  return renderWithApp(
    <Routes>
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="/sessions" element={<LocationEcho />} />
      <Route path="/machines" element={<LocationEcho />} />
      <Route path="/users" element={<LocationEcho />} />
    </Routes>,
    { route: '/dashboard' }
  );
}

/** 与路由表同一套守卫顺序（RequireAuth → RequireAdmin → /dashboard）；路由表本身归地基任务，这里不直接引用 */
function renderDashboardBehindGuards() {
  return renderWithApp(
    <Routes>
      <Route path="/login" element={<LocationEcho />} />
      <Route path="/403" element={<LocationEcho />} />
      <Route element={<RequireAuth />}>
        <Route element={<RequireAdmin />}>
          <Route path="/dashboard" element={<DashboardPage />} />
        </Route>
      </Route>
    </Routes>,
    { route: '/dashboard' }
  );
}

function mockQueryResult<T>(overrides: Record<string, unknown> = {}) {
  return {
    data: undefined as T | undefined,
    isPending: false,
    isFetching: false,
    error: null,
    dataUpdatedAt: new Date(2026, 11, 7, 11, 20, 41).getTime(),
    refetch: vi.fn().mockResolvedValue({}),
    ...overrides,
  };
}

describe('DashboardPage', () => {
  const createUserMutateAsync = vi.fn();
  const rechargeMutateAsync = vi.fn();
  const restartMutateAsync = vi.fn();
  const healthCheckMutateAsync = vi.fn();
  const originalMatchMedia = window.matchMedia;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    vi.clearAllMocks();
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }

    vi.mocked(useDashboardStats).mockReturnValue(mockQueryResult({ data: MOCK_STATS }) as never);
    vi.mocked(useRecentSessions).mockReturnValue(mockQueryResult({ data: MOCK_SESSIONS }) as never);
    vi.mocked(useDashboardMachines).mockReturnValue(mockQueryResult({ data: machinesWithRecentLastSeen() }) as never);
    vi.mocked(useQuickCreateUser).mockReturnValue({ mutateAsync: createUserMutateAsync, isPending: false } as never);
    vi.mocked(useQuickRecharge).mockReturnValue({ mutateAsync: rechargeMutateAsync, isPending: false } as never);
    vi.mocked(useRestartMachine).mockReturnValue({ mutateAsync: restartMutateAsync, isPending: false } as never);
    vi.mocked(useMachineHealthCheck).mockReturnValue({
      mutateAsync: healthCheckMutateAsync,
      isPending: false,
    } as never);
    vi.mocked(searchUsers).mockResolvedValue([
      { id: 11, username: 'e2e_user_a', credits: 1200 },
      { id: 12, username: 'e2e_user_b', credits: 0 },
    ]);
    vi.mocked(lookupUser).mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('展示统计卡、更新时间、最近会话与机器状态', () => {
    renderDashboard();

    expect(screen.getByTestId('dashboard-updated-at')).toHaveTextContent('更新于 11:20:41');
    expect(screen.getByTestId('stat-active-sessions')).toHaveTextContent('4');
    expect(screen.getByTestId('stat-online-machines')).toHaveTextContent('共 4 台 · 在线率 75%');
    expect(screen.getByTestId('stat-used-credits')).toHaveTextContent('18,840');

    const rows = screen.getAllByTestId('recent-session-row');
    expect(rows).toHaveLength(MOCK_SESSIONS.length);
    // machine_name 为 null 时显示「—」
    expect(rows[2]).toHaveTextContent('—');

    const machines = screen.getAllByTestId('machine-card');
    expect(machines).toHaveLength(4);
    // 在线机器：主机名、徽标、三项指标、会话数 / 上限、两个操作按钮
    expect(machines[0]).toHaveTextContent('gpu-node-01');
    expect(machines[0]).toHaveTextContent('在线');
    expect(machines[0]).toHaveTextContent('32%');
    expect(machines[0]).toHaveTextContent('41%');
    expect(machines[0]).toHaveTextContent('12%');
    expect(machines[0]).toHaveTextContent('会话 3 / 10');
    expect(within(machines[0]).getByTestId('machine-health-check')).toBeEnabled();
    expect(within(machines[0]).getByTestId('machine-restart')).toBeEnabled();
    // 上限为 0 显示「无上限」；达到 90% 的指标标红
    expect(machines[1]).toHaveTextContent('会话 5 / 无上限');
    expect(machines[1]).toHaveTextContent('91%');
    expect(within(machines[1]).getByText('91%')).toHaveClass('text-destructive');
    // 离线且 lastSeen 为 null
    expect(machines[2]).toHaveTextContent('离线');
    expect(machines[2]).toHaveTextContent('最后在线时间未知');
    expect(within(machines[2]).getByTestId('machine-restart')).toBeDisabled();
    expect(within(machines[2]).getByTestId('machine-health-check')).toBeEnabled();
    // 离线机器三项指标都显示「—」，不画进度条
    expect(machines[2].textContent?.match(/—/g)).toHaveLength(3);
    expect(machines[2].querySelector('[data-slot="progress"]')).not.toBeInTheDocument();
    // 离线但有最后在线时间
    expect(machines[3]).toHaveTextContent('最后在线 2 分钟前');
  });

  it('未登录访问 /dashboard 跳登录页并带回跳地址；普通用户跳 /403', () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      isPending: false,
      isSuccess: false,
      error: new ApiError(401, '未授权'),
    } as never);
    const anonymous = renderDashboardBehindGuards();
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/login?returnTo=%2Fdashboard');
    expect(screen.queryByTestId('dashboard-refresh')).not.toBeInTheDocument();
    anonymous.unmount();

    vi.mocked(useCurrentUser).mockReturnValue({
      isSuccess: true,
      data: { id: 2, username: 'bob', role: 'user' },
    } as never);
    renderDashboardBehindGuards();
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/403');
    expect(screen.queryByTestId('dashboard-refresh')).not.toBeInTheDocument();
  });

  it('三个查询都未成功过时更新时间显示「尚未加载」', () => {
    vi.mocked(useDashboardStats).mockReturnValue(mockQueryResult({ data: undefined, dataUpdatedAt: 0 }) as never);
    vi.mocked(useRecentSessions).mockReturnValue(mockQueryResult({ data: [], dataUpdatedAt: 0 }) as never);
    vi.mocked(useDashboardMachines).mockReturnValue(mockQueryResult({ data: [], dataUpdatedAt: 0 }) as never);

    renderDashboard();
    expect(screen.getByTestId('dashboard-updated-at')).toHaveTextContent('尚未加载');
  });

  it('渲染三种空态与三种错误态且独立重试', async () => {
    const user = userEvent.setup();
    vi.mocked(useRecentSessions).mockReturnValue(mockQueryResult({ data: [] }) as never);
    vi.mocked(useDashboardMachines).mockReturnValue(mockQueryResult({ data: [] }) as never);
    const { unmount } = renderDashboard();

    expect(screen.getByTestId('dashboard-recent-sessions-empty')).toHaveTextContent('暂无会话');
    expect(screen.getByTestId('dashboard-machines-empty')).toHaveTextContent('暂无机器');
    unmount();

    const retryStats = vi.fn();
    const retrySessions = vi.fn();
    const retryMachines = vi.fn();
    vi.mocked(useDashboardStats).mockReturnValue(
      mockQueryResult({ data: undefined, error: new Error('stats fail'), refetch: retryStats }) as never
    );
    vi.mocked(useRecentSessions).mockReturnValue(
      mockQueryResult({ data: undefined, error: new Error('sessions fail'), refetch: retrySessions }) as never
    );
    vi.mocked(useDashboardMachines).mockReturnValue(
      mockQueryResult({ data: undefined, error: new Error('machines fail'), refetch: retryMachines }) as never
    );

    renderDashboard();
    expect(screen.getByTestId('dashboard-stats-error')).toHaveTextContent('统计数据加载失败');
    expect(screen.getByTestId('dashboard-recent-sessions-error')).toHaveTextContent('最近会话加载失败');
    expect(screen.getByTestId('dashboard-machines-error')).toHaveTextContent('机器状态加载失败');

    await user.click(screen.getByTestId('dashboard-stats-retry'));
    expect(retryStats).toHaveBeenCalledTimes(1);

    await user.click(within(screen.getByTestId('dashboard-recent-sessions-error')).getByTestId('error-retry'));
    expect(retrySessions).toHaveBeenCalledTimes(1);

    await user.click(within(screen.getByTestId('dashboard-machines-error')).getByTestId('error-retry'));
    expect(retryMachines).toHaveBeenCalledTimes(1);
  });

  it('延迟 300ms 出现三种骨架屏', () => {
    vi.useFakeTimers();
    vi.mocked(useDashboardStats).mockReturnValue(mockQueryResult({ data: undefined, isPending: true }) as never);
    vi.mocked(useRecentSessions).mockReturnValue(mockQueryResult({ data: undefined, isPending: true }) as never);
    vi.mocked(useDashboardMachines).mockReturnValue(mockQueryResult({ data: undefined, isPending: true }) as never);

    renderDashboard();
    expect(screen.queryByTestId('dashboard-stats-skeleton')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-recent-sessions-skeleton')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-machines-skeleton')).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByTestId('dashboard-stats-skeleton')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-recent-sessions-skeleton')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-machines-skeleton')).toBeInTheDocument();
  });

  it('点击刷新让 ["dashboard"] 失效，且刷新期间按钮禁用', async () => {
    const user = userEvent.setup();
    const { queryClient } = renderDashboard();

    let resolveInvalidate: (() => void) | undefined;
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInvalidate = resolve;
        })
    );

    const refreshBtn = screen.getByTestId('dashboard-refresh');
    await user.click(refreshBtn);

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(refreshBtn).toBeDisabled();

    resolveInvalidate?.();
    await waitFor(() => expect(refreshBtn).toBeEnabled());
  });

  it('仅对 created / connected / disconnected 渲染查看器链接，且属性正确', () => {
    renderDashboard();

    const rows = screen.getAllByTestId('recent-session-row');
    // 前 3 条：created / connected / disconnected
    for (let i = 0; i < 3; i += 1) {
      const link = within(rows[i]).getByTestId('recent-session-viewer');
      expect(link.tagName).toBe('A');
      expect(link).toHaveAttribute('href', `/chrome-viewer/index.html?sessionId=${MOCK_SESSIONS[i].id}&autoConnect=1`);
      expect(link).toHaveAttribute('target', '_blank');
      const rel = link.getAttribute('rel') ?? '';
      expect(rel).toContain('noopener');
      expect(rel).toContain('noreferrer');
      expect(link).toHaveAttribute('aria-label', '打开查看器');
    }

    // 后 3 条：completed / error / expired
    for (let i = 3; i < 6; i += 1) {
      expect(within(rows[i]).queryByTestId('recent-session-viewer')).not.toBeInTheDocument();
    }
  });

  it('最近会话「会话 ID」列在用户列之后，复制完整 ID 且点 ID 和复制均不跳详情', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    renderDashboard();

    const headers = screen.getAllByRole('columnheader').map((el) => el.textContent?.trim());
    expect(headers[0]).toBe('用户');
    expect(headers[1]).toBe('会话 ID');

    const secondId = MOCK_SESSIONS[1].id;
    const rows = screen.getAllByTestId('recent-session-row');
    const idText = within(rows[1]).getByTestId('recent-session-id');
    expect(idText).toHaveTextContent(`${secondId.slice(0, 8)}…`);
    expect(idText).toHaveAttribute('data-session-id', secondId);

    const copyBtn = within(rows[1]).getByTestId('recent-session-id-copy');
    expect(copyBtn).toHaveAttribute('data-session-id', secondId);
    expect(copyBtn).toHaveAttribute('aria-label', '复制会话 ID');

    await user.click(copyBtn);
    expect(writeText).toHaveBeenCalledWith(secondId);
    expect(toast.success).toHaveBeenCalledWith('已复制');
    expect(screen.queryByTestId('location-echo')).not.toBeInTheDocument();

    // 点 ID 文本也不跳详情
    await user.click(idText);
    expect(screen.queryByTestId('location-echo')).not.toBeInTheDocument();
  });

  it('点击会话行或按回车跳 /sessions?session=<id>，点击机器卡跳 /machines?machine=<id>', async () => {
    const user = userEvent.setup();
    const { unmount } = renderDashboard();

    await user.click(screen.getAllByTestId('recent-session-row')[0]);
    expect(screen.getByTestId('location-echo')).toHaveTextContent(`/sessions?session=${MOCK_SESSIONS[0].id}`);
    unmount();

    const view2 = renderDashboard();
    const row = screen.getAllByTestId('recent-session-row')[1];
    row.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('location-echo')).toHaveTextContent(`/sessions?session=${MOCK_SESSIONS[1].id}`);
    view2.unmount();

    const view3 = renderDashboard();
    await user.click(screen.getAllByTestId('machine-card')[0]);
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/machines?machine=gpu-node-01');
    view3.unmount();

    const view4 = renderDashboard();
    await user.click(screen.getByTestId('dashboard-recent-sessions-all'));
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/sessions');
    view4.unmount();

    renderDashboard();
    await user.click(screen.getByTestId('dashboard-machines-all'));
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/machines');
  });

  it('移动端视口渲染会话卡片（含会话 ID、查看详情、带文字的打开查看器）', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('767px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    renderDashboard();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const rows = screen.getAllByTestId('recent-session-row');
    expect(rows).toHaveLength(MOCK_SESSIONS.length);
    expect(within(rows[1]).getByTestId('recent-session-id')).toHaveTextContent(`${MOCK_SESSIONS[1].id.slice(0, 8)}…`);
    expect(within(rows[1]).getByTestId('recent-session-detail')).toHaveTextContent('查看详情');
    expect(within(rows[1]).getByTestId('recent-session-viewer')).toHaveTextContent('打开查看器');
  });

  it('健康检查：healthy / unhealthy / 报错三种 Toast 与同行重启按钮禁用', async () => {
    const user = userEvent.setup();
    let resolvePending: ((value: unknown) => void) | undefined;
    healthCheckMutateAsync.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        })
    );

    renderDashboard();
    const firstCard = screen.getAllByTestId('machine-card')[0];
    const checkBtn = within(firstCard).getByTestId('machine-health-check');
    const restartBtn = within(firstCard).getByTestId('machine-restart');

    await user.click(checkBtn);
    expect(restartBtn).toBeDisabled();
    expect(checkBtn).toBeDisabled();

    resolvePending?.({ machineId: 'gpu-node-01', status: 'healthy', grpcConnected: true, responseTime: 42 });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('「gpu-node-01」健康检查通过，响应 42 毫秒'));

    healthCheckMutateAsync.mockResolvedValueOnce({
      machineId: 'gpu-node-01',
      status: 'unhealthy',
      grpcConnected: false,
      error: '连接超时',
    });
    await user.click(checkBtn);
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('「gpu-node-01」健康检查未通过：连接超时'));

    healthCheckMutateAsync.mockRejectedValueOnce(new ApiError(404, '机器不存在'));
    await user.click(checkBtn);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('机器不存在'));
  });

  it('重启确认框：打开焦点在取消、取消不发请求、确认成功和失败分别提示', async () => {
    const user = userEvent.setup();
    renderDashboard();

    const firstCard = screen.getAllByTestId('machine-card')[0];
    await user.click(within(firstCard).getByTestId('machine-restart'));

    const dialog = screen.getByTestId('restart-confirm');
    expect(dialog).toHaveTextContent('重启机器「gpu-node-01」？');
    expect(screen.getByTestId('restart-confirm-cancel')).toHaveFocus();

    await user.click(screen.getByTestId('restart-confirm-cancel'));
    expect(restartMutateAsync).not.toHaveBeenCalled();

    restartMutateAsync.mockResolvedValueOnce({ success: true, id: 'gpu-node-01' });
    await user.click(within(firstCard).getByTestId('machine-restart'));
    await user.click(screen.getByTestId('restart-confirm-confirm'));
    await waitFor(() => expect(restartMutateAsync).toHaveBeenCalledWith('gpu-node-01'));
    expect(toast.success).toHaveBeenCalledWith('已向「gpu-node-01」发送重启命令');

    restartMutateAsync.mockRejectedValueOnce(new ApiError(400, '机器未连接，无法发送重启命令'));
    await user.click(within(firstCard).getByTestId('machine-restart'));
    await user.click(screen.getByTestId('restart-confirm-confirm'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('机器未连接，无法发送重启命令'));
  });

  it('重启确认框按 Esc 关闭不发请求，焦点回到重启按钮', async () => {
    const user = userEvent.setup();
    renderDashboard();
    const restartBtn = within(screen.getAllByTestId('machine-card')[0]).getByTestId('machine-restart');

    await user.click(restartBtn);
    expect(screen.getByTestId('restart-confirm')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('restart-confirm')).not.toBeInTheDocument());
    expect(restartMutateAsync).not.toHaveBeenCalled();
    await waitFor(() => expect(restartBtn).toHaveFocus());
  });

  it('充值下拉展开时 Esc 只收起下拉，再按一次才关闭对话框', async () => {
    const user = userEvent.setup();
    renderDashboard();

    await user.click(screen.getByTestId('dashboard-quick-recharge'));
    await user.click(screen.getByRole('combobox', { name: /选择用户/ }));
    await user.type(await screen.findByTestId('quick-recharge-user-input'), 'e2e');
    expect(await screen.findByTestId('quick-recharge-user-option-11')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('quick-recharge-user-option-11')).not.toBeInTheDocument());
    expect(screen.getByTestId('quick-recharge-dialog')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('quick-recharge-dialog')).not.toBeInTheDocument());
  });

  it('充值用户搜索 300ms 防抖：打开下拉先取初始列表，输入期间不发带关键字的请求，停顿后只发一次', async () => {
    // 每个字符间隔 100ms：远小于 300ms 的防抖窗口
    const user = userEvent.setup({ delay: 100 });
    renderDashboard();

    await user.click(screen.getByTestId('dashboard-quick-recharge'));
    await user.click(screen.getByRole('combobox', { name: /选择用户/ }));
    // 打开下拉：共享 UserSelect 自己决定先取一份初始列表（空关键字，A2.11 第 2 条不断言时机）
    await waitFor(() => expect(vi.mocked(searchUsers)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(searchUsers)).toHaveBeenNthCalledWith(1, '', expect.any(AbortSignal));

    const input = await screen.findByTestId('quick-recharge-user-input');
    await user.type(input, 'e2e');
    // 防抖窗口内连续输入：带关键字的请求一次都没发
    expect(vi.mocked(searchUsers)).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(vi.mocked(searchUsers)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(searchUsers)).toHaveBeenNthCalledWith(2, 'e2e', expect.any(AbortSignal));
    expect(await screen.findByTestId('quick-recharge-user-option-11')).toBeInTheDocument();
  });

  it('对话框关闭后焦点回到触发它的按钮（不依赖浏览器是否在点击时聚焦按钮）', async () => {
    const user = userEvent.setup();
    renderDashboard();

    // 先把焦点放在别的控件上，再用不改变焦点的方式打开对话框：
    // 模拟 Safari 这类点击按钮不会让按钮获得焦点的浏览器
    screen.getByTestId('dashboard-recent-sessions-all').focus();
    fireEvent.click(screen.getByTestId('dashboard-quick-create'));
    expect(screen.getByTestId('quick-create-username')).toHaveFocus();
    await user.click(screen.getByTestId('quick-create-cancel'));
    await waitFor(() => expect(screen.queryByTestId('quick-create-user-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('dashboard-quick-create')).toHaveFocus());

    screen.getByTestId('dashboard-recent-sessions-all').focus();
    fireEvent.click(screen.getByTestId('dashboard-quick-recharge'));
    await user.click(screen.getByRole('combobox', { name: /选择用户/ }));
    expect(await screen.findByTestId('quick-recharge-user-input')).toHaveFocus();
    await user.click(screen.getByTestId('quick-recharge-cancel'));
    await waitFor(() => expect(screen.queryByTestId('quick-recharge-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('dashboard-quick-recharge')).toHaveFocus());
  });

  it('新建成功后结果对话框容器获得焦点', async () => {
    const user = userEvent.setup();
    renderDashboard();

    await user.click(screen.getByTestId('dashboard-quick-create'));
    await user.type(screen.getByTestId('quick-create-username'), 'e2e_focus_user');
    createUserMutateAsync.mockResolvedValueOnce({
      id: 43,
      username: 'e2e_focus_user',
      email: null,
      role: 'user',
      status: 'active',
      credits: 0,
      api_key: 'pk_focus_key',
    });
    await user.click(screen.getByTestId('quick-create-submit'));

    expect(await screen.findByTestId('quick-create-result')).toBeInTheDocument();
    // 直接比较 activeElement：toHaveFocus 对「容器包含了获得焦点的子元素」的情况判定偏松
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('quick-create-user-dialog')));
  });

  it('新建用户对话框：预填 16 位合规密码、换一个、校验、创建结果态与复制、查看用户、未保存放弃确认', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    renderDashboard();

    await user.click(screen.getByTestId('dashboard-quick-create'));
    expect(screen.getByTestId('quick-create-user-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('quick-create-username')).toHaveFocus();

    const pwdInput = screen.getByTestId('quick-create-password') as HTMLInputElement;
    expect(pwdInput.value).toHaveLength(16);
    expect(pwdInput.value).toMatch(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/);

    const pwds = new Set<string>();
    for (let i = 0; i < 3; i += 1) {
      await user.click(screen.getByTestId('quick-create-regenerate'));
      pwds.add(pwdInput.value);
    }
    expect(pwds.size).toBe(3);

    // 校验失败不发请求
    await user.type(screen.getByTestId('quick-create-username'), 'ab');
    await user.click(screen.getByTestId('quick-create-submit'));
    expect(await screen.findByText('用户名至少 3 个字符')).toBeInTheDocument();
    expect(createUserMutateAsync).not.toHaveBeenCalled();

    // 合法提交（邮箱留空不含 email）
    await user.clear(screen.getByTestId('quick-create-username'));
    await user.type(screen.getByTestId('quick-create-username'), 'e2e_new_user');
    const submittedPwd = pwdInput.value;
    createUserMutateAsync.mockResolvedValueOnce({
      id: 42,
      username: 'e2e_new_user',
      email: null,
      role: 'user',
      status: 'active',
      credits: 0,
      api_key: 'pk_live_secret_key_42',
    });

    await user.click(screen.getByTestId('quick-create-submit'));
    await waitFor(() => expect(createUserMutateAsync).toHaveBeenCalledTimes(1));
    expect(createUserMutateAsync).toHaveBeenCalledWith({
      username: 'e2e_new_user',
      password: submittedPwd,
      role: 'user',
      credits: 0,
    });
    expect(toast.success).toHaveBeenCalledWith('用户「e2e_new_user」已创建');

    expect(screen.getByTestId('quick-create-result')).toBeInTheDocument();
    expect(screen.getByTestId('quick-create-result-key')).toHaveTextContent('pk_live_secret_key_42');
    expect(screen.getByTestId('quick-create-result-password')).toHaveTextContent(submittedPwd);

    await user.click(screen.getByTestId('quick-create-result-copy-key'));
    expect(writeText).toHaveBeenCalledWith('pk_live_secret_key_42');

    await user.click(screen.getByTestId('quick-create-result-copy-password'));
    expect(writeText).toHaveBeenCalledWith(submittedPwd);

    await user.click(screen.getByTestId('quick-create-result-view-user'));
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/users?user=42');
  });

  it('新建用户对话框：409 保持表单态且不丢内容，未保存改动关闭弹 discard-dialog', async () => {
    const user = userEvent.setup();
    renderDashboard();

    await user.click(screen.getByTestId('dashboard-quick-create'));
    await user.type(screen.getByTestId('quick-create-username'), 'taken_user');
    createUserMutateAsync.mockRejectedValueOnce(new ApiError(409, '用户名已存在'));

    await user.click(screen.getByTestId('quick-create-submit'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('用户名已存在'));
    expect(screen.getByTestId('quick-create-username')).toHaveValue('taken_user');

    await user.click(screen.getByTestId('quick-create-cancel'));
    expect(screen.getByTestId('discard-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('discard-dialog-cancel')).toHaveFocus();
    await user.click(screen.getByTestId('discard-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('quick-create-user-dialog')).not.toBeInTheDocument());
  });

  it('充值对话框：搜索选人、余额展示、启用金额框并聚焦、快捷金额、校验与提交', async () => {
    const user = userEvent.setup();
    renderDashboard();

    await user.click(screen.getByTestId('dashboard-quick-recharge'));
    await user.click(screen.getByRole('combobox', { name: /选择用户/ }));
    const searchInput = await screen.findByTestId('quick-recharge-user-input');
    expect(screen.getByLabelText('搜索用户')).toBe(searchInput);
    expect(searchInput).toHaveFocus();
    expect(screen.getByTestId('quick-recharge-amount')).toBeDisabled();
    expect(screen.getByTestId('quick-recharge-reason')).toBeDisabled();
    expect(screen.getByTestId('quick-recharge-submit')).toBeDisabled();

    await user.type(searchInput, 'e2e');
    const option = await screen.findByTestId('quick-recharge-user-option-11');
    expect(option).toHaveAttribute('data-user-id', '11');
    expect(option).toHaveTextContent('e2e_user_a');
    expect(option).toHaveTextContent('1,200');

    await user.click(option);
    expect(screen.getByTestId('quick-recharge-selected')).toHaveTextContent('当前余额 1,200 积分');
    const amountInput = screen.getByTestId('quick-recharge-amount');
    expect(amountInput).toBeEnabled();
    expect(amountInput).toHaveFocus();
    expect(screen.getByTestId('quick-recharge-submit')).toBeDisabled();

    // 快捷金额
    await user.click(screen.getByTestId('quick-recharge-preset-500'));
    expect(amountInput).toHaveValue('500');

    // 金额非法时不发请求
    await user.clear(amountInput);
    await user.type(amountInput, '0');
    await user.click(screen.getByTestId('quick-recharge-submit'));
    expect(await screen.findByText('充值金额至少为 1')).toBeInTheDocument();
    expect(rechargeMutateAsync).not.toHaveBeenCalled();

    // 合法提交（无备注不含 reason）
    await user.clear(amountInput);
    await user.type(amountInput, '100');
    rechargeMutateAsync.mockResolvedValueOnce({ id: 11, username: 'e2e_user_a', credits: 1300 });
    await user.click(screen.getByTestId('quick-recharge-submit'));

    await waitFor(() => expect(rechargeMutateAsync).toHaveBeenCalledWith({ userId: 11, body: { amount: 100 } }));
    expect(toast.success).toHaveBeenCalledWith('已为「e2e_user_a」充值 100 积分，当前余额 1,300');
  });

  it('充值对话框：带备注提交、400 保留内容、以及已填金额关闭弹 discard-dialog', async () => {
    const user = userEvent.setup();
    renderDashboard();

    await user.click(screen.getByTestId('dashboard-quick-recharge'));
    await user.click(screen.getByRole('combobox', { name: /选择用户/ }));
    await user.type(await screen.findByTestId('quick-recharge-user-input'), 'e2e');
    await user.click(await screen.findByTestId('quick-recharge-user-option-11'));

    await user.type(screen.getByTestId('quick-recharge-amount'), '50');
    await user.type(screen.getByTestId('quick-recharge-reason'), '测试充值');

    rechargeMutateAsync.mockRejectedValueOnce(new ApiError(400, '无效的点数金额'));
    await user.click(screen.getByTestId('quick-recharge-submit'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('无效的点数金额'));
    expect(screen.getByTestId('quick-recharge-amount')).toHaveValue('50');
    expect(screen.getByTestId('quick-recharge-reason')).toHaveValue('测试充值');

    // 改备注后再试 Ctrl+Enter 提交
    rechargeMutateAsync.mockResolvedValueOnce({ id: 11, username: 'e2e_user_a', credits: 1250 });
    fireEvent.keyDown(screen.getByTestId('quick-recharge-reason'), { key: 'Enter', ctrlKey: true });
    await waitFor(() =>
      expect(rechargeMutateAsync).toHaveBeenCalledWith({
        userId: 11,
        body: { amount: 50, reason: '测试充值' },
      })
    );

    // 重新打开后填金额按取消弹 discard-dialog
    await user.click(screen.getByTestId('dashboard-quick-recharge'));
    await user.click(screen.getByRole('combobox', { name: /选择用户/ }));
    await user.type(await screen.findByTestId('quick-recharge-user-input'), 'e2e');
    await user.click(await screen.findByTestId('quick-recharge-user-option-11'));
    await user.type(screen.getByTestId('quick-recharge-amount'), '10');
    await user.click(screen.getByTestId('quick-recharge-cancel'));

    expect(screen.getByTestId('discard-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('discard-dialog-cancel')).toHaveFocus();
  });

  it('新建用户未改动直接关闭，充值用户搜索空结果与错误重试', async () => {
    const user = userEvent.setup();
    renderDashboard();

    await user.click(screen.getByTestId('dashboard-quick-create'));
    await user.click(screen.getByTestId('quick-create-cancel'));
    expect(screen.queryByTestId('discard-dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('quick-create-user-dialog')).not.toBeInTheDocument();

    // 搜索无匹配用户
    vi.mocked(searchUsers).mockResolvedValueOnce([]);
    await user.click(screen.getByTestId('dashboard-quick-recharge'));
    await user.click(screen.getByRole('combobox', { name: /选择用户/ }));
    const input = await screen.findByTestId('quick-recharge-user-input');
    await user.type(input, 'zzz_no_such_user');
    expect(await screen.findByText('没有匹配的用户')).toBeInTheDocument();

    // 搜索报错并点击重试恢复
    vi.mocked(searchUsers)
      .mockRejectedValueOnce(new ApiError(500, '服务异常'))
      .mockResolvedValueOnce([{ id: 11, username: 'e2e_user_a', credits: 1200 }]);
    await user.clear(input);
    await user.type(input, 'e2e');
    expect(await screen.findByText('用户列表加载失败')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('quick-recharge-user-option-11')).toBeInTheDocument();

    // 键盘方向键 + Enter 选中，随后清除选择重置金额与备注
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByTestId('quick-recharge-selected')).toHaveTextContent('当前余额 1,200 积分');

    await user.click(screen.getByLabelText('清除选择'));
    expect(screen.queryByTestId('quick-recharge-selected')).not.toBeInTheDocument();
    expect(screen.getByTestId('quick-recharge-amount')).toBeDisabled();
  });

  it('新建用户多字段错误时焦点落到第一个出错字段，移动端卡片支持复制 ID 与点查看详情', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const { unmount } = renderDashboard();

    await user.click(screen.getByTestId('dashboard-quick-create'));
    await user.type(screen.getByTestId('quick-create-username'), 'valid_user');
    const pwd = screen.getByTestId('quick-create-password');
    await user.clear(pwd);
    await user.type(pwd, 'abc');
    await user.type(screen.getByTestId('quick-create-email'), 'not-an-email');
    const credits = screen.getByTestId('quick-create-credits');
    await user.clear(credits);
    await user.type(credits, '-1');
    await user.click(screen.getByTestId('quick-create-submit'));

    expect(await screen.findByText('密码至少 8 个字符')).toBeInTheDocument();
    expect(screen.getByText('邮箱格式不正确')).toBeInTheDocument();
    expect(screen.getByText('积分不能为负数')).toBeInTheDocument();
    expect(pwd).toHaveFocus();
    expect(createUserMutateAsync).not.toHaveBeenCalled();
    unmount();

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('767px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    renderDashboard();
    const firstCard = screen.getAllByTestId('recent-session-row')[0];
    await user.click(within(firstCard).getByTestId('recent-session-id-copy'));
    expect(writeText).toHaveBeenCalledWith(MOCK_SESSIONS[0].id);

    await user.click(within(firstCard).getByTestId('recent-session-detail'));
    expect(screen.getByTestId('location-echo')).toHaveTextContent(`/sessions?session=${MOCK_SESSIONS[0].id}`);
  });
});
