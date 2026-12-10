import { QueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { renderWithApp } from '@/test/render';
import { CloudReconciliationDialog } from '../components/CloudReconciliationDialog';
import type { CloudPricingItem } from '../types';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
  },
}));

const ok = new Response(null, { status: 200 });

const pricingItems: CloudPricingItem[] = [
  {
    id: 1,
    providerKind: 'cloudflare',
    displayName: 'Cloudflare Browser Run',
    currency: 'USD',
    pricePerHour: 0.09,
    billingIncrementSeconds: 1,
    freeDailySeconds: 600,
    freeMonthlySeconds: null,
    quotaResetHourUtc: 0,
    dailyBudgetSeconds: null,
    sourceUrl: null,
    notes: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

describe('CloudReconciliationDialog', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.resetAllMocks();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  });

  afterEach(() => {
    queryClient.clear();
  });

  it('校验错误文案：坏对账期、空厂商；不通过不提交', async () => {
    const user = userEvent.setup();
    renderWithApp(<CloudReconciliationDialog pricing={pricingItems} onClose={vi.fn()} />, { route: '/cloud' });
    await user.type(screen.getByLabelText('对账期'), '2026-13');
    await user.click(screen.getByTestId('cloud-reconciliation-save'));
    // 2026-13 形状合法但月份不存在
    await waitFor(() => expect(screen.getByText('对账期的月份 / 日期不存在')).toBeInTheDocument());
    expect(screen.getByText('请选择厂商')).toBeInTheDocument();
    expect(vi.mocked(client.POST)).not.toHaveBeenCalled();
  });

  it('提交的请求体：数字换算、留空传 null；同一家同一期再次提交也是 POST（服务端 upsert）', async () => {
    const user = userEvent.setup();
    vi.mocked(client.POST).mockResolvedValue({
      data: { success: true, message: '对账记录已保存', data: { id: 1 } },
      error: undefined,
      response: ok,
    } as never);
    renderWithApp(<CloudReconciliationDialog pricing={pricingItems} initialKind="cloudflare" onClose={vi.fn()} />, {
      route: '/cloud',
    });
    await user.type(screen.getByLabelText('对账期'), '2026-12');
    // 厂商下拉已按 initialKind 预选
    await user.type(screen.getByLabelText('厂商认的秒数'), '3600');
    await user.type(screen.getByLabelText('厂商认的费用'), '0.42');
    await user.click(screen.getByTestId('cloud-reconciliation-save'));
    await waitFor(() => expect(vi.mocked(client.POST)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(client.POST)).toHaveBeenCalledWith(
      '/api/admin/cloud/reconciliation',
      expect.objectContaining({
        body: { period: '2026-12', providerKind: 'cloudflare', reportedSeconds: 3600, reportedCost: 0.42, note: null },
      })
    );
  });
});
