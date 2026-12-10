import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { renderWithApp } from '@/test/render';
import MachinesPage from '../components/MachinesPage';
import type { MachineItem } from '../types';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
    DELETE: vi.fn(),
  },
}));

function LocationSpy() {
  const location = useLocation();
  return <div data-testid="location-spy">{`${location.pathname}${location.search}`}</div>;
}

const machinesFixture: MachineItem[] = [
  {
    id: 'm-online',
    hostname: 'gpu-node-01',
    ip: '192.0.2.11',
    grpcPort: 50051,
    proxyPort: 3000,
    cpuUsage: 37,
    memoryUsage: 46,
    diskUsage: 32,
    instanceCount: 4,
    maxInstances: 10,
    status: 'online',
    lastSeen: '2026-12-07T11:20:36.000Z',
    activeSessions: 4,
    healthStatus: 'healthy',
    backendType: 'local' as const,
    schedulingTier: 'primary' as const,
    remoteProviders: null,
  },
  {
    id: 'm-busy',
    hostname: 'gpu-node-02',
    ip: '192.0.2.12',
    grpcPort: 50051,
    proxyPort: 3000,
    cpuUsage: 91,
    memoryUsage: 77,
    diskUsage: 55,
    instanceCount: 10,
    maxInstances: 10,
    status: 'busy',
    lastSeen: '2026-12-07T11:20:29.000Z',
    activeSessions: 10,
    healthStatus: 'warning',
    backendType: 'local' as const,
    schedulingTier: 'primary' as const,
    remoteProviders: null,
  },
  {
    id: 'm-offline',
    hostname: 'edge-node-01',
    ip: '198.51.100.21',
    grpcPort: null,
    proxyPort: null,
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
];

function renderPage(route = '/machines') {
  return renderWithApp(
    <Routes>
      <Route
        path="/machines"
        element={
          <>
            <MachinesPage />
            <LocationSpy />
          </>
        }
      />
      <Route path="/sessions" element={<LocationSpy />} />
    </Routes>,
    { route }
  );
}

describe('MachinesPage', () => {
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

  it('renders skeleton during delayed load, then displays table rows and count (AC-machines-01, 02)', async () => {
    let resolveReq: ((value: unknown) => void) | undefined;
    vi.mocked(client.GET).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReq = resolve;
        }) as never
    );

    renderPage();
    await waitFor(() => expect(screen.getByTestId('machines-table-skeleton')).toBeInTheDocument(), { timeout: 1000 });

    act(() => {
      resolveReq?.({
        data: { success: true, data: { items: machinesFixture, total: machinesFixture.length } },
        response: new Response(null, { status: 200 }),
      });
    });

    expect(await screen.findByTestId('machine-count')).toHaveTextContent('共 3 台机器');
    // Busy machine restart enabled; offline machine restart disabled
    const busyRows = document.querySelectorAll('[data-row-id="m-busy"]');
    expect(busyRows.length).toBeGreaterThan(0);
    expect(within(busyRows[0] as HTMLElement).getByTestId('machine-row-restart')).not.toBeDisabled();

    const offlineRows = document.querySelectorAll('[data-row-id="m-offline"]');
    expect(within(offlineRows[0] as HTMLElement).getByTestId('machine-row-restart')).toBeDisabled();
    expect(screen.getAllByText('从未连接').length).toBeGreaterThan(0);
  });

  it('renders empty state without filter and error state with retry (AC-machines-06, 07)', async () => {
    const user = userEvent.setup();
    vi.mocked(client.GET).mockResolvedValueOnce({
      data: { success: true, data: { items: [], total: 0 } },
      response: new Response(null, { status: 200 }),
    } as never);

    const emptyView = renderPage();
    const empty = await screen.findByTestId('machines-table-empty');
    expect(empty).toHaveTextContent('还没有机器');
    expect(empty).toHaveTextContent('新增机器后，在这里管理它的状态和配置');
    emptyView.unmount();

    // Error state and retry
    vi.mocked(client.GET).mockResolvedValueOnce({
      error: { success: false, error: '数据库连接失败' },
      response: new Response(null, { status: 500 }),
    } as never);
    renderPage();
    const errEl = await screen.findByTestId('machines-table-error');
    expect(errEl).toHaveTextContent('机器列表加载失败');
    expect(errEl).toHaveTextContent('数据库连接失败');

    vi.mocked(client.GET).mockResolvedValueOnce({
      data: { success: true, data: { items: machinesFixture, total: 3 } },
      response: new Response(null, { status: 200 }),
    } as never);
    await user.click(within(errEl).getByTestId('error-retry'));
    expect(await screen.findByTestId('machine-count')).toHaveTextContent('共 3 台机器');
  });

  it('debounces search input and preserves machine drawer param on filter reset (AC-machines-03, 04, 08, 09)', async () => {
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines') {
        return {
          data: { success: true, data: { items: machinesFixture, total: 3 } },
          response: new Response(null, { status: 200 }),
        } as never;
      }
      if (path === '/api/admin/machines/{id}') {
        return {
          data: { success: true, data: machinesFixture[0] },
          response: new Response(null, { status: 200 }),
        } as never;
      }
      return { data: { success: true, data: [] }, response: new Response(null, { status: 200 }) } as never;
    });

    renderPage('/machines?status=online&machine=m-online');
    await screen.findByTestId('machine-count');

    // Reset filter clears status & q, keeps machine param!
    const filterBar = screen.getByTestId('machine-filter-bar');
    fireEvent.click(within(filterBar).getByRole('button', { name: '清除筛选', hidden: true }));
    await waitFor(() => {
      expect(screen.getByTestId('location-spy').textContent).toBe('/machines?machine=m-online');
    });

    // Search input debounces continuous typing
    const searchInput = screen.getByTestId('machine-search');
    fireEvent.change(searchInput, { target: { value: 'g' } });
    fireEvent.change(searchInput, { target: { value: 'gpu' } });
    await waitFor(
      () => {
        expect(screen.getByTestId('location-spy')).toHaveTextContent('q=gpu');
        expect(screen.getByTestId('location-spy')).toHaveTextContent('machine=m-online');
      },
      { timeout: 1000 }
    );
  });

  it('opens drawer on row click and closes it after deleting from drawer (AC-machines-08, 30)', async () => {
    const user = userEvent.setup();
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines') {
        return {
          data: { success: true, data: { items: machinesFixture, total: 3 } },
          response: new Response(null, { status: 200 }),
        } as never;
      }
      if (path === '/api/admin/machines/{id}') {
        return {
          data: { success: true, data: machinesFixture[0] },
          response: new Response(null, { status: 200 }),
        } as never;
      }
      return { data: { success: true, data: [] }, response: new Response(null, { status: 200 }) } as never;
    });
    vi.mocked(client.DELETE).mockResolvedValueOnce({
      data: { success: true, id: 'm-online' },
      response: new Response(null, { status: 200 }),
    } as never);

    renderPage();
    await screen.findByTestId('machine-count');

    const row = document.querySelector('tr[data-row-id="m-online"]') as HTMLElement;
    await user.click(row);
    await waitFor(() => expect(screen.getByTestId('location-spy')).toHaveTextContent('/machines?machine=m-online'));
    expect(await screen.findByTestId('machine-drawer')).toBeInTheDocument();

    await user.click(screen.getByTestId('machine-drawer-delete'));
    const confirmDialog = await screen.findByTestId('machine-confirm-delete');
    expect(confirmDialog).toHaveTextContent('删除后不可恢复');
    expect(screen.getByTestId('machine-confirm-delete-cancel')).toHaveFocus();
    await user.click(screen.getByTestId('machine-confirm-delete-confirm'));

    await waitFor(() => expect(screen.getByTestId('location-spy').textContent).toBe('/machines'));
  });

  it('shows batch bar with online count, runs batch restart/health, and supports check-all menu (AC-machines-32, 33, 35, 60, 61)', async () => {
    const user = userEvent.setup();
    vi.mocked(client.GET).mockResolvedValue({
      data: { success: true, data: { items: machinesFixture, total: 3 } },
      response: new Response(null, { status: 200 }),
    } as never);
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          total: 2,
          healthy: 2,
          unhealthy: 0,
          results: [
            { machineId: 'm-online', status: 'healthy' },
            { machineId: 'm-busy', status: 'healthy' },
          ],
        },
      },
      response: new Response(null, { status: 200 }),
    } as never);

    renderPage();
    await screen.findByTestId('machine-count');

    // Select all 3 rows via header checkbox
    const selectAll = screen.getByRole('checkbox', { name: '全选当前页' });
    await user.click(selectAll);
    const batchBar = await screen.findByTestId('batch-action-bar');
    expect(batchBar).toHaveTextContent('已选 3 项');
    expect(batchBar).toHaveTextContent('（2 台在线）');

    // Clear selection
    await user.click(within(batchBar).getByRole('button', { name: '取消选择' }));
    expect(screen.queryByTestId('batch-action-bar')).not.toBeInTheDocument();

    // Title more menu -> check all online machines
    await user.click(screen.getByTestId('machine-title-more'));
    await user.click(await screen.findByTestId('machine-menu-check-all'));
    const checkAllDialog = await screen.findByTestId('machine-confirm-check-all');
    expect(checkAllDialog).toHaveTextContent('对所有在线机器做健康检查？');
    expect(screen.getByTestId('machine-confirm-check-all-cancel')).toHaveFocus();

    // Cancel first (AC-machines-61)
    await user.click(screen.getByTestId('machine-confirm-check-all-cancel'));
    expect(client.POST).not.toHaveBeenCalled();

    // Confirm check-all (AC-machines-60) -> sends only online & busy machine ids
    await user.click(screen.getByTestId('machine-title-more'));
    await user.click(await screen.findByTestId('machine-menu-check-all'));
    await user.click(await screen.findByTestId('machine-confirm-check-all-confirm'));

    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    expect(client.POST).toHaveBeenCalledWith('/api/admin/machines/health-check/batch', {
      body: { machineIds: ['m-online', 'm-busy'] },
    });
    expect(await screen.findByTestId('batch-result-dialog')).toHaveTextContent('健康检查结果');
  });

  it('disables check-all menu item when no online machines exist and opens drawer with new id after create (AC-machines-16, 60)', async () => {
    const user = userEvent.setup();
    const toastSuccess = vi.spyOn(toast, 'success').mockReturnValue('created-toast');
    vi.mocked(client.GET).mockImplementation(async (path) => {
      if (path === '/api/admin/machines') {
        return {
          data: { success: true, data: { items: [machinesFixture[2]], total: 1 } },
          response: new Response(null, { status: 200 }),
        } as never;
      }
      if (path === '/api/admin/machines/{id}') {
        return {
          data: { success: true, data: { ...machinesFixture[2], id: 'new-uuid-888', hostname: 'fresh-node' } },
          response: new Response(null, { status: 200 }),
        } as never;
      }
      return { data: { success: true, data: [] }, response: new Response(null, { status: 200 }) } as never;
    });
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: {
        success: true,
        data: { id: 'new-uuid-888', hostname: 'fresh-node', ip: '192.0.2.88', maxInstances: 10, status: 'offline' },
      },
      response: new Response(null, { status: 201 }),
    } as never);

    renderPage();
    await screen.findByTestId('machine-count');

    await user.click(screen.getByTestId('machine-title-more'));
    const checkAllItem = await screen.findByTestId('machine-menu-check-all');
    expect(checkAllItem).toHaveAttribute('data-disabled');
    await user.keyboard('{Escape}');

    await user.click(screen.getByTestId('machine-create'));
    await user.type(await screen.findByTestId('machine-form-hostname'), 'fresh-node');
    await user.type(screen.getByTestId('machine-form-ip'), '192.0.2.88');
    await user.click(screen.getByTestId('machine-form-submit'));

    await waitFor(() => expect(screen.getByTestId('location-spy')).toHaveTextContent('/machines?machine=new-uuid-888'));
    expect(toastSuccess).toHaveBeenCalledWith(
      '机器已添加',
      expect.objectContaining({
        description: expect.stringContaining('new-uuid-888'),
      })
    );
  });

  it('handles row restart, mark offline without confirm, row health check, and header sorting without API calls (AC-machines-05, 14, 15, 26, 27, 29)', async () => {
    const user = userEvent.setup();
    const toastSuccess = vi.spyOn(toast, 'success').mockReturnValue('ok');
    const toastError = vi.spyOn(toast, 'error').mockReturnValue('err');
    vi.mocked(client.GET).mockResolvedValue({
      data: { success: true, data: { items: machinesFixture, total: 3 } },
      response: new Response(null, { status: 200 }),
    } as never);

    renderPage();
    await screen.findByTestId('machine-count');
    const initialGetCount = vi.mocked(client.GET).mock.calls.length;

    // Header sorting updates URL without issuing extra API requests (AC-machines-05)
    await user.click(screen.getByRole('button', { name: '最后心跳' }));
    await waitFor(() => expect(screen.getByTestId('location-spy').textContent).toContain('sort=lastSeen'));
    expect(vi.mocked(client.GET).mock.calls.length).toBe(initialGetCount);

    // Row restart opens confirm dialog with instance count and sends POST /restart (AC-machines-26)
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: { success: true, id: 'm-busy' },
      response: new Response(null, { status: 200 }),
    } as never);
    const busyRow = document.querySelector('tr[data-row-id="m-busy"]') as HTMLElement;
    await user.click(within(busyRow).getByTestId('machine-row-restart'));
    const restartDialog = await screen.findByTestId('machine-confirm-restart');
    expect(restartDialog).toHaveTextContent('这台机器上现在有 10 个浏览器实例在运行');
    expect(screen.getByTestId('machine-confirm-restart-cancel')).toHaveFocus();
    await user.click(screen.getByTestId('machine-confirm-restart-confirm'));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('重启命令已发送'));

    // Mark offline directly without confirm dialog (AC-machines-29)
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: { success: true, data: { id: 'm-online', status: 'offline' } },
      response: new Response(null, { status: 200 }),
    } as never);
    const onlineRow = document.querySelector('tr[data-row-id="m-online"]') as HTMLElement;
    await user.click(within(onlineRow).getByTestId('machine-row-more'));
    await user.click(await screen.findByTestId('machine-menu-offline'));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('已标记为离线'));

    // Row health check healthy & error (AC-machines-14, 15)
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          machineId: 'm-online',
          status: 'healthy',
          grpcConnected: true,
          responseTime: 18,
          checkedAt: '2026-12-07T11:20:00.000Z',
        },
      },
      response: new Response(null, { status: 200 }),
    } as never);
    await user.click(within(onlineRow).getByTestId('machine-row-health'));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith('gpu-node-01：健康，响应 18 毫秒', expect.any(Object))
    );

    vi.mocked(client.POST).mockResolvedValueOnce({
      error: { success: false, error: '内部错误' },
      response: new Response(null, { status: 500 }),
    } as never);
    await user.click(within(onlineRow).getByTestId('machine-row-health'));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('健康检查失败：内部错误', { duration: 6000 }));
  });

  it('batch restart excludes offline machines and reports partial failures in BatchResultDialog (AC-machines-32, 33, 34)', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error').mockReturnValue('batch-err');
    vi.mocked(client.GET).mockResolvedValue({
      data: { success: true, data: { items: machinesFixture, total: 3 } },
      response: new Response(null, { status: 200 }),
    } as never);
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: {
        success: true,
        message: 'partial',
        data: {
          restarted: ['m-busy'],
          failed: [{ machineId: 'm-online', error: '发送重启命令失败' }],
        },
      },
      response: new Response(null, { status: 200 }),
    } as never);

    renderPage();
    await screen.findByTestId('machine-count');

    await user.click(screen.getByRole('checkbox', { name: '全选当前页' }));
    await user.click(screen.getByTestId('machine-batch-restart'));
    const confirm = await screen.findByTestId('machine-confirm-batch-restart');
    expect(confirm).toHaveTextContent('所选 3 台机器里有 2 台在线，只会重启这 2 台；其余 1 台不在线，不做处理');
    await user.click(screen.getByTestId('machine-confirm-batch-restart-confirm'));

    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    expect(client.POST).toHaveBeenCalledWith('/api/admin/machines/batch-restart', {
      body: { machineIds: expect.arrayContaining(['m-online', 'm-busy']) },
    });
    const sentIds = (vi.mocked(client.POST).mock.calls[0]?.[1] as { body: { machineIds: string[] } }).body.machineIds;
    expect(sentIds).toHaveLength(2);
    expect(sentIds).not.toContain('m-offline');

    const resultDialog = await screen.findByTestId('batch-result-dialog');
    expect(resultDialog).toHaveTextContent('批量重启结果');
    expect(resultDialog).toHaveTextContent('成功 1 个，失败 1 个');
    expect(resultDialog).toHaveTextContent('gpu-node-01');
    expect(resultDialog).toHaveTextContent('发送重启命令失败');
    expect(toastError).toHaveBeenCalled();
  });
});
