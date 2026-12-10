import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { renderWithApp } from '@/test/render';
import { MachineFormDialog } from '../components/MachineFormDialog';
import type { MachineItem } from '../types';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
    DELETE: vi.fn(),
  },
}));

const sampleMachine: MachineItem = {
  id: 'machine-m5',
  hostname: 'gpu-node-05',
  ip: '192.0.2.50',
  grpcPort: 50051,
  proxyPort: 3000,
  cpuUsage: 20,
  memoryUsage: 30,
  diskUsage: 15,
  instanceCount: 2,
  maxInstances: 25,
  status: 'offline',
  lastSeen: '2026-12-07T10:00:00.000Z',
  activeSessions: 0,
  healthStatus: 'offline',
  backendType: 'local' as const,
  schedulingTier: 'primary' as const,
  remoteProviders: null,
};

describe('MachineFormDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fills all 5 fields when editing (including maxInstances=25) and submits full payload (AC-machines-20, 21)', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const toastSuccess = vi.spyOn(toast, 'success').mockReturnValue('t1');
    vi.mocked(client.PUT).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          id: 'machine-m5',
          hostname: 'e2e_renamed',
          ip: '192.0.2.50',
          grpcPort: 50051,
          proxyPort: 3000,
          maxInstances: 25,
          status: 'offline',
        },
      },
      response: new Response(null, { status: 200 }),
    } as never);

    const { queryClient } = renderWithApp(
      <MachineFormDialog open machine={sampleMachine} onOpenChange={onOpenChange} />
    );
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    expect(screen.getByText('编辑机器')).toBeInTheDocument();
    const hostnameInput = screen.getByTestId('machine-form-hostname');
    expect(hostnameInput).toHaveValue('gpu-node-05');
    expect(screen.getByTestId('machine-form-ip')).toHaveValue('192.0.2.50');
    expect(screen.getByTestId('machine-form-grpc-port')).toHaveValue(50051);
    expect(screen.getByTestId('machine-form-proxy-port')).toHaveValue(3000);
    expect(screen.getByTestId('machine-form-max-instances')).toHaveValue(25);
    expect(screen.getByTestId('machine-form-submit')).toHaveTextContent('保存');

    await user.clear(hostnameInput);
    await user.type(hostnameInput, 'e2e_renamed');
    await user.click(screen.getByTestId('machine-form-submit'));

    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    expect(client.PUT).toHaveBeenCalledWith('/api/admin/machines/{id}', {
      params: { path: { id: 'machine-m5' } },
      body: {
        hostname: 'e2e_renamed',
        ip: '192.0.2.50',
        grpcPort: 50051,
        proxyPort: 3000,
        maxInstances: 25,
        schedulingTier: 'primary',
      },
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(toastSuccess).toHaveBeenCalledWith('机器配置已更新');
  });

  it('omits empty port keys on create and passes new id to onCreated (AC-machines-16, 17)', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onCreated = vi.fn();
    const toastSuccess = vi.spyOn(toast, 'success').mockReturnValue('t2');
    vi.mocked(client.POST).mockResolvedValueOnce({
      data: {
        success: true,
        data: { id: 'new-machine-uuid', hostname: 'node-new', ip: '192.0.2.20', maxInstances: 25, status: 'offline' },
      },
      response: new Response(null, { status: 201 }),
    } as never);

    renderWithApp(<MachineFormDialog open onOpenChange={onOpenChange} onCreated={onCreated} />);

    await user.type(screen.getByTestId('machine-form-hostname'), 'node-new');
    await user.type(screen.getByTestId('machine-form-ip'), '192.0.2.20');
    const maxInput = screen.getByTestId('machine-form-max-instances');
    await user.clear(maxInput);
    await user.type(maxInput, '25');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    const callArg = vi.mocked(client.POST).mock.calls[0]?.[1] as { body: Record<string, unknown> };
    expect(callArg.body).toEqual({
      hostname: 'node-new',
      ip: '192.0.2.20',
      maxInstances: 25,
      schedulingTier: 'primary',
    });
    expect('grpcPort' in callArg.body).toBe(false);
    expect('proxyPort' in callArg.body).toBe(false);
    expect(onCreated).toHaveBeenCalledWith('new-machine-uuid');
    expect(toastSuccess).toHaveBeenCalledWith(
      '机器已添加',
      expect.objectContaining({
        duration: 6000,
      })
    );
  });

  it('omits null ports on edit save as well (AC-machines-22)', async () => {
    const user = userEvent.setup();
    vi.mocked(client.PUT).mockResolvedValueOnce({
      data: {
        success: true,
        data: { id: 'm6', hostname: 'node-m6', ip: '192.0.2.61', maxInstances: 10, status: 'offline' },
      },
      response: new Response(null, { status: 200 }),
    } as never);

    renderWithApp(
      <MachineFormDialog
        open
        machine={{ ...sampleMachine, id: 'm6', hostname: 'node-m6', grpcPort: null, proxyPort: null, maxInstances: 10 }}
        onOpenChange={vi.fn()}
      />
    );

    expect(screen.getByTestId('machine-form-grpc-port')).toHaveValue(null);
    expect(screen.getByTestId('machine-form-proxy-port')).toHaveValue(null);
    const ipInput = screen.getByTestId('machine-form-ip');
    await user.clear(ipInput);
    await user.type(ipInput, '192.0.2.61');
    await user.click(screen.getByTestId('machine-form-submit'));

    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    const callArg = vi.mocked(client.PUT).mock.calls[0]?.[1] as { body: Record<string, unknown> };
    expect(callArg.body).toEqual({
      hostname: 'node-m6',
      ip: '192.0.2.61',
      maxInstances: 10,
      schedulingTier: 'primary',
    });
    expect('grpcPort' in callArg.body).toBe(false);
    expect('proxyPort' in callArg.body).toBe(false);
  });

  it('shows validation errors, sets aria-invalid, focuses first error, and skips request (AC-machines-18)', async () => {
    const user = userEvent.setup();
    renderWithApp(<MachineFormDialog open onOpenChange={vi.fn()} />);

    const maxInput = screen.getByTestId('machine-form-max-instances');
    await user.clear(maxInput);
    await user.click(screen.getByTestId('machine-form-submit'));

    expect(await screen.findByText('请输入主机名')).toBeInTheDocument();
    expect(screen.getByText('请输入 IP 地址')).toBeInTheDocument();
    expect(screen.getByText('最大实例数必须是 1–1000 的整数')).toBeInTheDocument();
    expect(screen.getByTestId('machine-form-hostname')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('machine-form-hostname')).toHaveFocus();
    expect(client.POST).not.toHaveBeenCalled();
  });

  it('displays 409 conflict message under IP field and keeps dialog open (AC-machines-19)', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const toastError = vi.spyOn(toast, 'error').mockReturnValue('e1');
    vi.mocked(client.POST).mockResolvedValueOnce({
      error: { success: false, error: '该IP地址的机器已存在' },
      response: new Response(null, { status: 409 }),
    } as never);

    renderWithApp(<MachineFormDialog open onOpenChange={onOpenChange} />);

    await user.type(screen.getByTestId('machine-form-hostname'), 'dup-node');
    await user.type(screen.getByTestId('machine-form-ip'), '192.0.2.50');
    await user.click(screen.getByTestId('machine-form-submit'));

    expect(await screen.findByText('该IP地址的机器已存在')).toBeInTheDocument();
    expect(screen.getByTestId('machine-form-ip')).toHaveAttribute('aria-invalid', 'true');
    expect(toastError).toHaveBeenCalledWith('添加机器失败：该IP地址的机器已存在', { duration: 6000 });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('closes dialog and refreshes list when edit gets 404 (AC-machines-23)', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const toastError = vi.spyOn(toast, 'error').mockReturnValue('e404');
    vi.mocked(client.PUT).mockResolvedValueOnce({
      error: { success: false, error: '机器不存在' },
      response: new Response(null, { status: 404 }),
    } as never);

    const { queryClient } = renderWithApp(
      <MachineFormDialog open machine={sampleMachine} onOpenChange={onOpenChange} />
    );
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    await user.click(screen.getByTestId('machine-form-submit'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(toastError).toHaveBeenCalledWith('保存失败：机器不存在', { duration: 6000 });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['machines'] });
  });

  it('guards unsaved changes with discard-dialog focusing cancel and closes directly when clean (AC-machines-24)', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    renderWithApp(<MachineFormDialog open machine={sampleMachine} onOpenChange={onOpenChange} />);

    // Clean close on Esc
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId('discard-dialog')).not.toBeInTheDocument();

    onOpenChange.mockClear();
    // Make dirty then press Esc -> discard-dialog opens with cancel focused
    const hostnameInput = screen.getByTestId('machine-form-hostname');
    await user.type(hostnameInput, '-edited');
    await user.click(screen.getByTestId('machine-form-cancel'));

    expect(await screen.findByTestId('discard-dialog')).toBeInTheDocument();
    const continueBtn = screen.getByTestId('discard-dialog-cancel');
    expect(continueBtn).toHaveTextContent('继续编辑');
    expect(continueBtn).toHaveFocus();

    // Pressing Enter while focused on cancel keeps editing
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByTestId('discard-dialog')).not.toBeInTheDocument());
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(hostnameInput).toHaveValue('gpu-node-05-edited');

    // Open discard dialog again and confirm discard
    await user.click(screen.getByTestId('machine-form-cancel'));
    await user.click(await screen.findByTestId('discard-dialog-confirm'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
