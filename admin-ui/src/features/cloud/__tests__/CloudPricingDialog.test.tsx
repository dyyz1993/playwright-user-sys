import { QueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { renderWithApp } from '@/test/render';
import { CloudPricingDialog } from '../components/CloudPricingDialog';
import type { CloudPricingItem } from '../types';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
  },
}));

const ok = new Response(null, { status: 200 });

const pricing: CloudPricingItem = {
  id: 1,
  providerKind: 'cloudflare',
  displayName: 'Cloudflare Browser Run',
  currency: 'USD',
  pricePerHour: 0.09,
  billingIncrementSeconds: 1,
  freeDailySeconds: 600,
  freeMonthlySeconds: null,
  quotaResetHourUtc: 0,
  dailyBudgetSeconds: 1800,
  sourceUrl: null,
  notes: '旧备注',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('CloudPricingDialog', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.resetAllMocks();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  });

  afterEach(() => {
    queryClient.clear();
  });

  it('预填当前值', () => {
    renderWithApp(<CloudPricingDialog pricing={pricing} onClose={vi.fn()} />, { route: '/cloud' });
    expect(screen.getByLabelText('显示名')).toHaveValue('Cloudflare Browser Run');
    expect(screen.getByLabelText('币种')).toHaveValue('USD');
    expect(screen.getByLabelText('单价 / 小时')).toHaveValue('0.09');
    expect(screen.getByLabelText('计费粒度（秒）')).toHaveValue('1');
    expect(screen.getByLabelText('每日免费秒数')).toHaveValue('600');
    expect(screen.getByLabelText('每日免费秒数')).not.toBeRequired();
    expect(screen.getByLabelText('备注')).toHaveValue('旧备注');
    expect(screen.getByText('只影响之后的新会话；已有流水的单价快照不会变')).toBeInTheDocument();
  });

  it('校验错误文案显示在字段下方，坏值不提交', async () => {
    const user = userEvent.setup();
    renderWithApp(<CloudPricingDialog pricing={pricing} onClose={vi.fn()} />, { route: '/cloud' });
    await user.clear(screen.getByLabelText('单价 / 小时'));
    await user.type(screen.getByLabelText('单价 / 小时'), '-2');
    await user.click(screen.getByTestId('cloud-pricing-save'));
    await waitFor(() => expect(screen.getByText('单价 / 小时不能是负数')).toBeInTheDocument());
    expect(vi.mocked(client.PUT)).not.toHaveBeenCalled();
  });

  it('提交的请求体只含改动字段；清空的额度 / 备注传 null', async () => {
    const user = userEvent.setup();
    vi.mocked(client.PUT).mockResolvedValue({
      data: { success: true, message: '价目已更新', data: pricing },
      error: undefined,
      response: ok,
    } as never);
    renderWithApp(<CloudPricingDialog pricing={pricing} onClose={vi.fn()} />, { route: '/cloud' });
    await user.clear(screen.getByLabelText('单价 / 小时'));
    await user.type(screen.getByLabelText('单价 / 小时'), '0.1');
    await user.clear(screen.getByLabelText('每日免费秒数'));
    await user.clear(screen.getByLabelText('备注'));
    await user.click(screen.getByTestId('cloud-pricing-save'));
    await waitFor(() => expect(vi.mocked(client.PUT)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(client.PUT)).toHaveBeenCalledWith(
      '/api/admin/cloud/pricing/{kind}',
      expect.objectContaining({
        params: { path: { kind: 'cloudflare' } },
        body: { pricePerHour: 0.1, freeDailySeconds: null, notes: null },
      })
    );
  });
});
