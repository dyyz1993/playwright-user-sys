import { QueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, Routes, Route } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { renderWithApp } from '@/test/render';
import CloudPage from '../components/CloudPage';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
  },
}));

const ok = new Response(null, { status: 200 });

const usageItem = {
  id: 11,
  sessionId: 'sess-0001-long-id',
  userId: 7,
  username: 'e2e_cloud_user',
  machineId: 'machine-9',
  machineHostname: 'gateway-1',
  provider: 'cf-free',
  providerKind: 'cloudflare',
  providerSessionId: 'vendor-abc',
  schedulingTier: 'fallback',
  placement: 'auto',
  startedAt: '2026-12-08T01:02:03.000Z',
  endedAt: null,
  durationSeconds: 75,
  endReason: null,
  currency: 'USD',
  unitPricePerHour: 0.09,
  billingIncrementSeconds: 1,
  freeDailySeconds: 600,
  freeMonthlySeconds: null,
  billableSeconds: 75,
  estimatedCost: 0.0019,
  freeQuotaSeconds: 75,
  chargedCost: 0,
};

function overviewPayload(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      success: true,
      data: {
        summary: {
          sessions: 15,
          totalSeconds: 1500,
          estimatedCost: 0.0235,
          freeQuotaSeconds: 600,
          chargedCost: 0.0075,
          activeSessions: 2,
        },
        daily: [
          { date: '2026-12-08', sessions: 4, seconds: 300, estimatedCost: 0.01 },
          { date: '2026-12-09', sessions: 11, seconds: 1200, estimatedCost: 0.0135 },
        ],
        byProviderKind: [
          {
            providerKind: 'cloudflare',
            sessions: 15,
            seconds: 1500,
            estimatedCost: 0.0235,
            freeQuotaSeconds: 600,
            unitPricePerHour: 0.09,
            currency: 'USD',
            billingIncrementSeconds: 1,
            freeDailySeconds: 600,
            freeMonthlySeconds: null,
            dailyBudgetSeconds: 1800,
            todayBillableSeconds: 300,
          },
        ],
        byAccount: [{ userId: 7, username: 'e2e_cloud_user', sessions: 15, seconds: 1500, estimatedCost: 0.0235 }],
        byTier: [
          { schedulingTier: 'overflow', sessions: 3, seconds: 300, estimatedCost: 0.01 },
          { schedulingTier: 'fallback', sessions: 12, seconds: 1200, estimatedCost: 0.0135 },
        ],
        byEndReason: [{ endReason: 'idle_timeout', sessions: 9 }],
        // 契约补上 byPlacement 之前，readByPlacement 走兜底读取；mock 里按约定形状给
        byPlacement: [
          { placement: 'auto', sessions: 13, seconds: 1400 },
          { placement: 'cloud_only', sessions: 2, seconds: 100 },
        ],
        ...overrides,
      },
    },
    error: undefined,
    response: ok,
  };
}

const usagePayload = {
  data: { success: true, data: { items: [usageItem], total: 1, page: 1, limit: 20, totalPages: 1 } },
  error: undefined,
  response: ok,
};

const pricingPayload = {
  data: {
    success: true,
    data: {
      items: [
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
          dailyBudgetSeconds: 1800,
          sourceUrl: 'https://developers.example.com/pricing',
          notes: null,
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  },
  error: undefined,
  response: ok,
};

const reconciliationPayload = {
  data: {
    success: true,
    data: {
      items: [
        {
          id: 5,
          period: '2026-11',
          providerKind: 'cloudflare',
          ourSeconds: 3600,
          ourCost: 0.09,
          reportedSeconds: 3600,
          reportedCost: 0.09,
          differenceSeconds: 0,
          enteredBy: 1,
          note: '一致',
          updatedAt: '2026-12-01T08:00:00.000Z',
        },
        {
          id: 6,
          period: '2026-10',
          providerKind: 'cloudflare',
          ourSeconds: 1200,
          ourCost: 0.03,
          reportedSeconds: 1300,
          reportedCost: 0.04,
          differenceSeconds: -100,
          enteredBy: 1,
          note: null,
          updatedAt: '2026-11-01T08:00:00.000Z',
        },
      ],
    },
  },
  error: undefined,
  response: ok,
};

function mockApi({
  overview = overviewPayload(),
  usage = usagePayload,
  pricing = pricingPayload,
  reconciliation = reconciliationPayload,
}: { overview?: unknown; usage?: unknown; pricing?: unknown; reconciliation?: unknown } = {}) {
  vi.mocked(client.GET).mockImplementation((async (path: string) => {
    if (path === '/api/admin/cloud/overview') return overview;
    if (path === '/api/admin/cloud/usage') return usage;
    if (path === '/api/admin/cloud/pricing') return pricing;
    if (path === '/api/admin/cloud/reconciliation') return reconciliation;
    throw new Error(`unexpected path: ${path}`);
  }) as never);
}

/** 直接取请求的 query 对象：undefined 表示「没带这个参数」，比拼 URL 串可靠 */
function overviewCalls(): Record<string, unknown>[] {
  return vi
    .mocked(client.GET)
    .mock.calls.filter(([path]) => path === '/api/admin/cloud/overview')
    .map(([, init]) => (init as { params: { query: Record<string, unknown> } }).params.query);
}

function usageCalls(): Record<string, unknown>[] {
  return vi
    .mocked(client.GET)
    .mock.calls.filter(([path]) => path === '/api/admin/cloud/usage')
    .map(([, init]) => (init as { params: { query: Record<string, unknown> } }).params.query);
}

function lastUsageCall(): Record<string, unknown> {
  const calls = usageCalls();
  return calls[calls.length - 1] as Record<string, unknown>;
}

function LocationEcho() {
  const location = useLocation();
  return <div data-testid="location-echo">{`${location.pathname}${location.search}`}</div>;
}

function renderCloud(route = '/cloud') {
  return renderWithApp(
    <Routes>
      <Route
        path="/cloud"
        element={
          <>
            <CloudPage />
            <LocationEcho />
          </>
        }
      />
      <Route path="*" element={<LocationEcho />} />
    </Routes>,
    { route }
  );
}

const userSetup = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

describe('CloudPage', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-10T10:30:00.000Z'));
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    mockApi();
  });

  afterEach(() => {
    queryClient.clear();
    vi.useRealTimers();
    window.history.replaceState({}, '', '/');
  });

  it('首屏四个请求：总览不带 from / to（默认近 7 天），流水带默认分页；四张卡的数字和总览字段一一对上', async () => {
    renderCloud();
    await waitFor(() => expect(screen.getByTestId('cloud-card-sessions')).toBeInTheDocument());
    expect(within(screen.getByTestId('cloud-card-sessions')).getByText('15')).toBeInTheDocument();
    expect(within(screen.getByTestId('cloud-card-seconds')).getByText('25 分 00 秒')).toBeInTheDocument();
    expect(within(screen.getByTestId('cloud-card-cost')).getByText('$0.0235')).toBeInTheDocument();
    expect(within(screen.getByTestId('cloud-card-charged')).getByText('$0.0075')).toBeInTheDocument();
    const overviewUrl = overviewCalls()[0] as Record<string, unknown>;
    // 默认近 7 天的窗口直接下发给接口（UTC 日界）
    expect(overviewUrl.from).toBe('2026-12-04');
    expect(overviewUrl.to).toBe('2026-12-10');
    const usageUrl = usageCalls()[0] as Record<string, unknown>;
    expect(usageUrl.page).toBe(1);
    expect(usageUrl.limit).toBe(20);
  });

  it('点「本月」预设后 URL 与总览请求都带上本月窗口；预设不在 URL 里写默认值', async () => {
    const user = userSetup();
    renderCloud();
    await waitFor(() => expect(screen.getByTestId('cloud-range-tabs')).toBeInTheDocument());
    await user.click(screen.getByTestId('cloud-range-month'));
    await waitFor(() => expect(screen.getByTestId('location-echo').textContent).toContain('range=month'));
    const monthCall = overviewCalls().find((query) => query.from === '2026-12-01');
    expect(monthCall?.to).toBe('2026-12-10');
  });

  it('带 ?range=custom&from=&to= 直接打开时，总览请求带这两个日期', async () => {
    renderCloud('/cloud?range=custom&from=2026-01-05&to=2026-01-09');
    await waitFor(() => expect(overviewCalls().length).toBeGreaterThan(0));
    const url = overviewCalls()[0] as Record<string, unknown>;
    expect(url.from).toBe('2026-01-05');
    expect(url.to).toBe('2026-01-09');
  });

  it('优先级条：三档全画（主力为 0 也显示）、人话总结一字不差、放置段一点筛流水再点取消', async () => {
    const user = userSetup();
    renderCloud();
    await waitFor(() => expect(screen.getByTestId('cloud-priority-summary')).toBeInTheDocument());
    expect(screen.getByTestId('cloud-priority-summary').textContent).toBe(
      '扩容档 3 个（20%）、兜底档 12 个（80%）；其中 13 个是本地满了自动落到云端的，2 个是点名要云端的'
    );
    expect(screen.getByTestId('cloud-tier-bars-segment-primary').textContent).toContain('主力 0 个');

    await user.click(screen.getByTestId('cloud-placement-bars-segment-auto'));
    await waitFor(() => expect(screen.getByTestId('location-echo').textContent).toContain('placement=auto'));
    await waitFor(() => expect(lastUsageCall().placement).toBe('auto'));
    await user.click(screen.getByTestId('cloud-placement-bars-segment-auto'));
    await waitFor(() => expect(screen.getByTestId('location-echo').textContent).not.toContain('placement=auto'));
  });

  it('点账号和结束原因 chip 后：URL 与流水请求参数变化，再点取消', async () => {
    const user = userSetup();
    renderCloud();
    await waitFor(() => expect(screen.getByTestId('cloud-account-row')).toBeInTheDocument());

    await user.click(within(screen.getByTestId('cloud-account-row')).getByRole('button'));
    await waitFor(() => expect(screen.getByTestId('location-echo').textContent).toContain('userId=7'));
    await waitFor(() => expect(lastUsageCall().userId).toBe(7));
    await user.click(within(screen.getByTestId('cloud-account-row')).getByRole('button'));
    await waitFor(() => expect(screen.getByTestId('location-echo').textContent).not.toContain('userId=7'));

    await user.click(screen.getByTestId('cloud-end-reason-idle_timeout'));
    await waitFor(() => expect(screen.getByTestId('location-echo').textContent).toContain('endReason=idle_timeout'));
    await waitFor(() => expect(lastUsageCall().endReason).toBe('idle_timeout'));
  });

  it('点流水行打开抽屉：URL 带 usage=<id>，三组字段的值正确，会话 id 有一键复制', async () => {
    const user = userSetup();
    renderCloud();
    await waitFor(() => expect(screen.getByTestId('cloud-usage-table')).toBeInTheDocument());

    const row = screen.getAllByRole('row').find((item) => item.getAttribute('data-row-id') === '11');
    expect(row).toBeTruthy();
    await user.click(row as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('location-echo').textContent).toContain('usage=11'));
    expect(screen.getByTestId('cloud-usage-drawer-body')).toBeInTheDocument();

    const who = screen.getByTestId('cloud-usage-drawer-who');
    expect(who.textContent).toContain('sess-0001-long-id');
    expect(who.textContent).toContain('e2e_cloud_user');
    expect(who.textContent).toContain('兜底');
    expect(screen.getByTestId('cloud-usage-copy-session')).toBeInTheDocument();

    const when = screen.getByTestId('cloud-usage-drawer-when');
    expect(when.textContent).toContain('vendor-abc');
    expect(when.textContent).toContain('已运行 1 分 15 秒（在跑）');

    const pricing = screen.getByTestId('cloud-usage-drawer-pricing');
    expect(pricing.textContent).toContain('$0.09 / 小时');
    expect(pricing.textContent).toContain('免费额度抵扣');
  });

  it('区间内没有云端会话时显示空态说明与去机器页的链接', async () => {
    mockApi({
      overview: overviewPayload({
        summary: {
          sessions: 0,
          totalSeconds: 0,
          estimatedCost: 0,
          freeQuotaSeconds: 0,
          chargedCost: 0,
          activeSessions: 0,
        },
        byAccount: [],
        byEndReason: [],
      }),
      usage: {
        data: { success: true, data: { items: [], total: 0, page: 1, limit: 20, totalPages: 1 } },
        error: undefined,
        response: ok,
      },
    });
    renderCloud();
    await waitFor(() => expect(screen.getByTestId('cloud-empty')).toBeInTheDocument());
    expect(screen.getByTestId('cloud-empty').textContent).toContain('允许使用云端浏览器');
    expect(screen.getByTestId('cloud-empty').textContent).toContain('去机器页查看网关');
  });

  it('部分出错（总览挂、流水能出）各自独立并可以重试', async () => {
    const user = userSetup();
    mockApi({
      overview: {
        data: undefined,
        error: { success: false, error: '服务异常' },
        response: new Response(null, { status: 500 }),
      },
    });
    renderCloud();
    await waitFor(() => expect(screen.getByTestId('cloud-overview-error')).toBeInTheDocument());
    expect(screen.getByTestId('cloud-usage-table')).toBeInTheDocument();
    const callsBefore = vi
      .mocked(client.GET)
      .mock.calls.filter(([path]) => path === '/api/admin/cloud/overview').length;
    await user.click(screen.getByTestId('error-retry'));
    await waitFor(() => {
      const callsAfter = vi
        .mocked(client.GET)
        .mock.calls.filter(([path]) => path === '/api/admin/cloud/overview').length;
      expect(callsAfter).toBeGreaterThan(callsBefore);
    });
  });

  it('部分出错（流水挂、总览能出）：表格位置显示错误态', async () => {
    mockApi({
      usage: {
        data: undefined,
        error: { success: false, error: '流水失败' },
        response: new Response(null, { status: 500 }),
      },
    });
    renderCloud();
    await waitFor(() => expect(screen.getByTestId('cloud-usage-error')).toBeInTheDocument());
    expect(screen.getByTestId('cloud-summary-cards')).toBeInTheDocument();
  });

  it('对账列表：一致打勾、不一致显示差额（秒数与费用）', async () => {
    renderCloud();
    await waitFor(() => expect(screen.getByTestId('cloud-reconciliation')).toBeInTheDocument());
    const rows = screen.getAllByRole('row');
    const matched = rows.find((row) => row.getAttribute('data-row-id') === '5');
    const mismatched = rows.find((row) => row.getAttribute('data-row-id') === '6');
    expect(matched?.textContent).toContain('3,600 秒 / $0.09');
    expect(mismatched?.textContent).toContain('-100 秒');
    expect(mismatched?.textContent).toContain('$0.01');
  });
});
