import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { renderWithApp } from '@/test/render';
import { MachineDetailDrawer } from '../components/MachineDetailDrawer';
import type { HealthCheckResult, MachineDetail, MachineItem, MachineSessionItem } from '../types';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
    DELETE: vi.fn(),
  },
}));

function LocationDisplay() {
  const loc = useLocation();
  return <div data-testid="current-location">{`${loc.pathname}${loc.search}`}</div>;
}

const machineOnline: MachineItem = {
  id: 'machine-gpu-01',
  hostname: 'gpu-node-01',
  ip: '192.0.2.11',
  grpcPort: 50051,
  proxyPort: 3000,
  cpuUsage: 91,
  memoryUsage: 85,
  diskUsage: 32,
  instanceCount: 10,
  maxInstances: 10,
  status: 'busy',
  lastSeen: '2026-12-07T10:00:00.000Z',
  activeSessions: 2,
  healthStatus: 'warning',
  backendType: 'local' as const,
  schedulingTier: 'primary' as const,
  remoteProviders: null,
};

const detailOnline: MachineDetail = {
  id: 'machine-gpu-01',
  hostname: 'gpu-node-01',
  ip: '192.0.2.11',
  grpcPort: 50051,
  proxyPort: 3000,
  cpuUsage: 91,
  memoryUsage: 85,
  diskUsage: 32,
  instanceCount: 10,
  maxInstances: 10,
  status: 'busy',
  lastSeen: '2026-12-07T10:00:00.000Z',
  activeSessions: 2,
  healthStatus: 'warning',
  backendType: 'local' as const,
  schedulingTier: 'primary' as const,
  remoteProviders: null,
};

function makeSession(index: number, overrides: Partial<MachineSessionItem> = {}): MachineSessionItem {
  const sec = String(index % 60).padStart(2, '0');
  return {
    id: `sess-${String(index).padStart(4, '0')}-abcdef`,
    status: index % 2 === 0 ? 'connected' : 'created',
    machine_id: 'machine-gpu-01',
    port: 9222,
    start_time: `2026-12-07T10:00:${sec}.000Z`,
    end_time: null,
    disconnected_at: null,
    duration: 90,
    credits_used: 5,
    screenshot_url: null,
    last_activity: `2026-12-07T10:01:${sec}.000Z`,
    error_message: null,
    created_at: `2026-12-07T10:${String(Math.floor(index / 60)).padStart(2, '0')}:${sec}.000Z`,
    updated_at: `2026-12-07T10:01:${sec}.000Z`,
    user_id: 42,
    ...overrides,
  };
}

describe('MachineDetailDrawer', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('shows stale alert with cached list data when detail API fails (AC-machines-11a)', async () => {
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines/{id}') {
        return {
          error: { success: false, error: '服务繁忙' },
          response: new Response(null, { status: 500 }),
        } as never;
      }
      return { data: { success: true, data: [] }, response: new Response(null, { status: 200 }) } as never;
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['machines', 'list', {}], { items: [machineOnline], total: 1 });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/machines?machine=machine-gpu-01']}>
          <MachineDetailDrawer
            machineId="machine-gpu-01"
            onClose={vi.fn()}
            onEdit={vi.fn()}
            onAction={vi.fn()}
            onHealthCheck={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByText('最新数据加载失败，当前显示的是列表数据')).toBeInTheDocument();
    expect(screen.getAllByText('gpu-node-01').length).toBeGreaterThan(0);
    expect(screen.getByText('过高')).toBeInTheDocument();
    expect(screen.getAllByText('偏高').length).toBeGreaterThanOrEqual(2);
    // busy machine can restart
    expect(screen.getByTestId('machine-drawer-restart')).not.toBeDisabled();
  });

  it('云端网关详情展示机器类型档位与 provider 列表（云端浏览器池化调度）', async () => {
    const gatewayDetail: MachineDetail = {
      ...detailOnline,
      backendType: 'remote',
      schedulingTier: 'fallback',
      remoteProviders: [{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }],
    };
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines/{id}') {
        return { data: { success: true, data: gatewayDetail }, response: new Response(null, { status: 200 }) } as never;
      }
      return { data: { success: true, data: [] }, response: new Response(null, { status: 200 }) } as never;
    });

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/machines?machine=machine-gpu-01']}>
          <MachineDetailDrawer
            machineId="machine-gpu-01"
            onClose={vi.fn()}
            onEdit={vi.fn()}
            onAction={vi.fn()}
            onHealthCheck={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    // 类型 + 档位标识
    expect(await screen.findByText('云端')).toBeInTheDocument();
    expect(screen.getByText('兜底')).toBeInTheDocument();
    // provider 列表：名称、类型、并发上限
    expect(screen.getByText('云端 Provider')).toBeInTheDocument();
    expect(screen.getByText('cf-free')).toBeInTheDocument();
    expect(screen.getByText(/cloudflare · 并发上限 3/)).toBeInTheDocument();
  });

  it('shows 404 error state with back-to-list button when machine not found (AC-machines-11b)', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines/{id}') {
        return {
          error: { success: false, error: '机器不存在' },
          response: new Response(null, { status: 404 }),
        } as never;
      }
      return { data: { success: true, data: [] }, response: new Response(null, { status: 200 }) } as never;
    });

    renderWithApp(
      <MachineDetailDrawer
        machineId="missing-id"
        onClose={onClose}
        onEdit={vi.fn()}
        onAction={vi.fn()}
        onHealthCheck={vi.fn()}
      />,
      { route: '/machines?machine=missing-id' }
    );

    expect(await screen.findByTestId('machine-drawer-error')).toHaveTextContent('机器不存在');
    await user.click(screen.getByRole('button', { name: '返回列表' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('renders health panel states: unchecked, checking, result, and error (AC-machines-13, 15)', async () => {
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines/{id}') {
        return { data: { success: true, data: detailOnline }, response: new Response(null, { status: 200 }) } as never;
      }
      return { data: { success: true, data: [] }, response: new Response(null, { status: 200 }) } as never;
    });

    const healthResult: HealthCheckResult = {
      machineId: 'machine-gpu-01',
      status: 'healthy',
      grpcConnected: true,
      responseTime: 23,
      activeInstances: 4,
      systemInfo: { cpuUsage: 37, memoryUsage: 46, diskUsage: 32 },
      checkedAt: '2026-12-07T11:18:02.000Z',
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = (ui: React.ReactElement) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/machines?machine=machine-gpu-01']}>{ui}</MemoryRouter>
      </QueryClientProvider>
    );

    // 1. Unchecked
    const { rerender } = render(
      wrap(
        <MachineDetailDrawer
          machineId="machine-gpu-01"
          onClose={vi.fn()}
          onEdit={vi.fn()}
          onAction={vi.fn()}
          onHealthCheck={vi.fn()}
        />
      )
    );
    expect(await screen.findByText('尚未检查')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '立即检查' })).toBeInTheDocument();

    // 2. Checking
    rerender(
      wrap(
        <MachineDetailDrawer
          machineId="machine-gpu-01"
          isCheckingHealth
          onClose={vi.fn()}
          onEdit={vi.fn()}
          onAction={vi.fn()}
          onHealthCheck={vi.fn()}
        />
      )
    );
    expect(screen.getByTestId('machine-drawer-health')).toBeDisabled();
    expect(screen.getAllByText('检查中…').length).toBeGreaterThan(0);

    // 3. Result
    rerender(
      wrap(
        <MachineDetailDrawer
          machineId="machine-gpu-01"
          healthResult={healthResult}
          onClose={vi.fn()}
          onEdit={vi.fn()}
          onAction={vi.fn()}
          onHealthCheck={vi.fn()}
        />
      )
    );
    const panel = screen.getByTestId('machine-health-panel');
    expect(panel).toHaveTextContent('已连接');
    expect(panel).toHaveTextContent('23 毫秒');
    expect(panel).toHaveTextContent('CPU 37% · 内存 46% · 磁盘 32%');
    expect(screen.getByRole('button', { name: '重新检查' })).toBeInTheDocument();

    // 4. Error
    rerender(
      wrap(
        <MachineDetailDrawer
          machineId="machine-gpu-01"
          healthError="内部错误"
          onClose={vi.fn()}
          onEdit={vi.fn()}
          onAction={vi.fn()}
          onHealthCheck={vi.fn()}
        />
      )
    );
    expect(screen.getByTestId('machine-health-panel')).toHaveTextContent('健康检查请求失败：内部错误');
  });

  it('shows 50-item cap notice only at 50 items, supports empty/error states, and always keeps machine-sessions-all link (AC-machines-12, 48, 62)', async () => {
    const fiftySessions = Array.from({ length: 50 }, (_, i) => makeSession(i + 1));
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines/{id}') {
        return { data: { success: true, data: detailOnline }, response: new Response(null, { status: 200 }) } as never;
      }
      return { data: { success: true, data: fiftySessions }, response: new Response(null, { status: 200 }) } as never;
    });

    const firstView = renderWithApp(
      <Routes>
        <Route
          path="/machines"
          element={
            <>
              <MachineDetailDrawer
                machineId="machine-gpu-01"
                onClose={vi.fn()}
                onEdit={vi.fn()}
                onAction={vi.fn()}
                onHealthCheck={vi.fn()}
              />
              <LocationDisplay />
            </>
          }
        />
        <Route path="/sessions" element={<LocationDisplay />} />
      </Routes>,
      { route: '/machines?machine=machine-gpu-01' }
    );

    expect(await screen.findByText('进行中 50 个')).toBeInTheDocument();
    expect(screen.getByText('只显示最近 50 个')).toBeInTheDocument();
    const allLink = screen.getByTestId('machine-sessions-all');
    expect(allLink).toHaveAttribute('href', '/sessions?machine=machine-gpu-01');
    firstView.unmount();

    // 49 sessions: no cap notice
    const fortyNine = fiftySessions.slice(0, 49);
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines/{id}') {
        return { data: { success: true, data: detailOnline }, response: new Response(null, { status: 200 }) } as never;
      }
      return { data: { success: true, data: fortyNine }, response: new Response(null, { status: 200 }) } as never;
    });
    const secondView = renderWithApp(
      <MachineDetailDrawer
        machineId="machine-gpu-01"
        onClose={vi.fn()}
        onEdit={vi.fn()}
        onAction={vi.fn()}
        onHealthCheck={vi.fn()}
      />,
      { route: '/machines?machine=machine-gpu-01' }
    );
    expect(await screen.findByText('进行中 49 个')).toBeInTheDocument();
    expect(screen.queryByText('只显示最近 50 个')).not.toBeInTheDocument();
    secondView.unmount();

    // Empty sessions still renders machine-sessions-all
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines/{id}') {
        return { data: { success: true, data: detailOnline }, response: new Response(null, { status: 200 }) } as never;
      }
      return { data: { success: true, data: [] }, response: new Response(null, { status: 200 }) } as never;
    });
    const thirdView = renderWithApp(
      <MachineDetailDrawer
        machineId="machine-gpu-01"
        onClose={vi.fn()}
        onEdit={vi.fn()}
        onAction={vi.fn()}
        onHealthCheck={vi.fn()}
      />,
      { route: '/machines?machine=machine-gpu-01' }
    );
    expect(await screen.findByTestId('machine-sessions-empty')).toHaveTextContent('这台机器上没有进行中的会话');
    expect(screen.getByTestId('machine-sessions-all')).toBeInTheDocument();
    thirdView.unmount();

    // Offline machine disables restart and offline buttons
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines/{id}') {
        return {
          data: { success: true, data: { ...detailOnline, status: 'offline', healthStatus: 'offline' } },
          response: new Response(null, { status: 200 }),
        } as never;
      }
      return {
        error: { success: false, error: '查询会话失败' },
        response: new Response(null, { status: 500 }),
      } as never;
    });
    renderWithApp(
      <MachineDetailDrawer
        machineId="machine-off"
        onClose={vi.fn()}
        onEdit={vi.fn()}
        onAction={vi.fn()}
        onHealthCheck={vi.fn()}
      />,
      { route: '/machines?machine=machine-off' }
    );
    await waitFor(() => expect(screen.getByTestId('machine-sessions-error')).toBeInTheDocument());
    expect(screen.getAllByTestId('machine-drawer-restart').at(-1)).toBeDisabled();
    expect(screen.getAllByTestId('machine-drawer-offline').at(-1)).toBeDisabled();
  });
});
