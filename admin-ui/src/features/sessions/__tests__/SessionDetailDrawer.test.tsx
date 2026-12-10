import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { useRuntimeConfig } from '@/api/queries';
import { renderWithApp } from '@/test/render';
import { useRefreshSessionStatus, useReleaseSession, useSessionDetail } from '../api';
import { SessionDetailDrawer } from '../components/SessionDetailDrawer';
import type { SessionDetail } from '../types';

vi.mock('@/api/queries', () => ({
  useRuntimeConfig: vi.fn(),
}));

vi.mock('../api', () => ({
  useSessionDetail: vi.fn(),
  useReleaseSession: vi.fn(),
  useRefreshSessionStatus: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const BASE_SESSION: SessionDetail = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  user_id: 42,
  machine_id: 'machine-node-01-abcdef',
  port: 9222,
  status: 'connected',
  options: {
    viewport: { width: 1280, height: 720 },
    timezone: 'Asia/Shanghai',
  },
  start_time: '2026-12-07T05:59:03.000Z',
  end_time: null,
  duration: 720,
  credits_used: 5,
  created_at: '2026-12-07T05:59:01.000Z',
  updated_at: '2026-12-07T06:11:21.000Z',
  username: 'zhangsan',
  machine_name: 'gpu-node-01',
  machine_ip: '192.0.2.10',
  machine_proxy_port: 3000,
  last_activity: '2026-12-07T06:11:21.000Z',
  error_message: null,
  screenshot_url: null,
  backendType: 'local',
  remoteProvider: null,
};

describe('SessionDetailDrawer', () => {
  const releaseMutateAsync = vi.fn();
  const refreshMutateAsync = vi.fn();
  const refetch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useRuntimeConfig).mockReturnValue({
      data: {
        managerUrl: 'manager.example.com:3000',
        grpcPort: 50051,
        proxyPort: 3000,
        demo: { enabled: false, idleTimeoutSeconds: 300 },
        limits: { maxUploadBytes: 10, maxRechargeAmount: 1000, maxBatchUsers: 100, maxSessionBatch: 500 },
      },
    } as never);
    vi.mocked(useSessionDetail).mockReturnValue({
      data: BASE_SESSION,
      isPending: false,
      error: null,
      refetch,
    } as never);
    vi.mocked(useReleaseSession).mockReturnValue({
      mutateAsync: releaseMutateAsync,
      isPending: false,
    } as never);
    vi.mocked(useRefreshSessionStatus).mockReturnValue({
      mutateAsync: refreshMutateAsync,
      isPending: false,
    } as never);
  });

  it('shows not-found error state on 404 or 400 and retry state on 500 (AC-sessions-17)', async () => {
    vi.mocked(useSessionDetail).mockReturnValueOnce({
      data: undefined,
      isPending: false,
      error: new ApiError(404, '会话不存在'),
      refetch,
    } as never);

    renderWithApp(<SessionDetailDrawer />, { route: '/sessions?session=00000000-0000-0000-0000-000000000000' });
    const errBox = screen.getByTestId('session-drawer-error');
    expect(errBox).toHaveTextContent('会话不存在');
    expect(within(errBox).getByRole('button', { name: '返回列表' })).toBeInTheDocument();

    vi.mocked(useSessionDetail).mockReturnValueOnce({
      data: undefined,
      isPending: false,
      error: new ApiError(400, '无效 ID'),
      refetch,
    } as never);
    renderWithApp(<SessionDetailDrawer />, { route: '/sessions?session=bad-id' });
    expect(screen.getAllByText('会话不存在').length).toBeGreaterThan(0);

    vi.mocked(useSessionDetail).mockReturnValueOnce({
      data: undefined,
      isPending: false,
      error: new ApiError(500, '数据库异常'),
      refetch,
    } as never);
    const user = userEvent.setup();
    renderWithApp(<SessionDetailDrawer />, { route: '/sessions?session=550e8400-e29b-41d4-a716-446655440000' });
    const retryBtn = screen.getByTestId('error-retry');
    await user.click(retryBtn);
    expect(refetch).toHaveBeenCalled();
  });

  it('renders connection info 6 rows, machine ID copy button, and redacts sensitive options (AC-sessions-14/65/69/71)', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);

    vi.mocked(useSessionDetail).mockReturnValue({
      data: {
        ...BASE_SESSION,
        options: {
          viewport: { width: 1280, height: 720 },
          timezone: 'Asia/Shanghai',
          storageState: {
            cookies: [
              { name: 'sid', value: 'cookie-value-must-not-show', domain: 'example.com', path: '/' },
              { name: 'b', value: '2', domain: 'example.com', path: '/' },
              { name: 'c', value: '3', domain: 'example.com', path: '/' },
            ],
            origins: [
              { origin: 'https://a.example.com', localStorage: [] },
              { origin: 'https://b.example.com', localStorage: [] },
            ],
          },
          cookies: { secret: 'hide-me' },
          localStorage: { token: 'hide-ls' },
        },
      },
      isPending: false,
      error: null,
      refetch,
    } as never);

    renderWithApp(<SessionDetailDrawer />, { route: `/sessions?session=${BASE_SESSION.id}` });

    const conn = screen.getByTestId('session-connection-info');
    expect(screen.getByTestId('session-conn-ws')).toHaveTextContent(
      `ws://manager.example.com:3000/ws/connect?sessionId=${BASE_SESSION.id}`
    );
    expect(screen.getByTestId('session-conn-http')).toHaveTextContent('http://192.0.2.10:9222');
    expect(screen.getByTestId('session-conn-api')).toHaveTextContent(`GET /api/sessions/${BASE_SESSION.id}`);
    expect(within(conn).getByRole('button', { name: '复制 WebSocket 地址' })).toBeInTheDocument();
    expect(within(conn).getByRole('button', { name: '复制 HTTP 代理地址' })).toBeInTheDocument();
    expect(within(conn).getByRole('button', { name: '复制 API 端点' })).toBeInTheDocument();
    expect(within(conn).getByRole('button', { name: '复制机器 IP' })).toBeInTheDocument();
    expect(within(conn).getByRole('button', { name: '复制代理端口' })).toBeInTheDocument();
    expect(within(conn).getByRole('button', { name: '复制会话端口' })).toBeInTheDocument();

    // API 端点复制的是不带 GET 前缀的路径
    await user.click(within(conn).getByRole('button', { name: '复制 API 端点' }));
    expect(writeText).toHaveBeenLastCalledWith(`/api/sessions/${BASE_SESSION.id}`);

    // 机器 ID 复制完整 ID
    await user.click(screen.getByRole('button', { name: '复制机器 ID' }));
    expect(writeText).toHaveBeenLastCalledWith('machine-node-01-abcdef');

    // options 打码且不含明文 cookie
    const optionsEl = screen.getByTestId('session-options');
    expect(optionsEl).toHaveTextContent('〔已隐藏，3 条〕');
    expect(optionsEl).toHaveTextContent('〔已隐藏，2 项〕');
    expect(optionsEl).toHaveTextContent('〔已隐藏，1 条〕');
    expect(optionsEl.textContent).not.toContain('cookie-value-must-not-show');
    expect(optionsEl.textContent).not.toContain('hide-me');
    expect(optionsEl.textContent).not.toContain('hide-ls');
  });

  it('renders error_message as plain text and ignores external screenshot_url (AC-sessions-18)', () => {
    vi.mocked(useSessionDetail).mockReturnValue({
      data: {
        ...BASE_SESSION,
        status: 'error',
        error_message: '<img onerror="alert(1)" /><b>bold</b>',
        screenshot_url: 'https://evil.example.com/shot.png',
        options: null,
      },
      isPending: false,
      error: null,
      refetch,
    } as never);

    renderWithApp(<SessionDetailDrawer />, { route: `/sessions?session=${BASE_SESSION.id}` });
    expect(screen.getByText('<img onerror="alert(1)" /><b>bold</b>')).toBeInTheDocument();
    expect(screen.queryByAltText('会话截图')).not.toBeInTheDocument();
    expect(screen.getByText('无浏览器选项')).toBeInTheDocument();
    expect(screen.queryByTestId('session-connection-info')).not.toBeInTheDocument();
    expect(screen.queryByTestId('session-drawer-viewer')).not.toBeInTheDocument();
    expect(screen.getByTestId('session-drawer-release')).toBeInTheDocument();
  });

  it('hides release, viewer, and connection info for completed and expired sessions (AC-sessions-66)', () => {
    for (const status of ['completed', 'expired'] as const) {
      vi.mocked(useSessionDetail).mockReturnValue({
        data: { ...BASE_SESSION, status },
        isPending: false,
        error: null,
        refetch,
      } as never);
      const { unmount } = renderWithApp(<SessionDetailDrawer />, { route: `/sessions?session=${BASE_SESSION.id}` });
      expect(screen.queryByTestId('session-drawer-release')).not.toBeInTheDocument();
      expect(screen.queryByTestId('session-drawer-viewer')).not.toBeInTheDocument();
      expect(screen.queryByTestId('session-connection-info')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('releases session from drawer with focus on cancel, handles 409 session_already_finished as success (AC-sessions-22/24)', async () => {
    const user = userEvent.setup();
    releaseMutateAsync.mockRejectedValueOnce(new ApiError(409, 'session_already_finished'));

    renderWithApp(<SessionDetailDrawer />, { route: `/sessions?session=${BASE_SESSION.id}` });
    await user.click(screen.getByTestId('session-drawer-release'));

    const dialog = screen.getByTestId('session-confirm-release');
    expect(dialog).toHaveTextContent('结束这个会话？');
    await waitFor(() => {
      expect(screen.getByTestId('session-confirm-release-cancel')).toHaveFocus();
    });

    await user.click(screen.getByTestId('session-confirm-release-confirm'));
    await waitFor(() => expect(releaseMutateAsync).toHaveBeenCalledWith(BASE_SESSION.id));
    expect(toast.success).toHaveBeenCalledWith('会话已结束');
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByTestId('session-drawer')).toBeInTheDocument();
  });

  it('refreshes session status from drawer (AC-sessions-25)', async () => {
    const user = userEvent.setup();
    refreshMutateAsync.mockResolvedValueOnce({ updated: 1, sessions: [{ id: BASE_SESSION.id, status: 'connected' }] });

    renderWithApp(<SessionDetailDrawer />, { route: `/sessions?session=${BASE_SESSION.id}` });
    await user.click(screen.getByTestId('session-drawer-refresh'));

    await waitFor(() => expect(refreshMutateAsync).toHaveBeenCalledWith([BASE_SESSION.id]));
    expect(toast.success).toHaveBeenCalledWith('状态已刷新');
  });
});
