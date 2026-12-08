import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import type { UserSelectProps } from '@/components/shared/UserSelect';
import { renderWithApp } from '@/test/render';
import type * as CreditsApi from '../api';
import { lookupUser, searchUsers } from '../api';
import CreditsPage from '../components/CreditsPage';
import type { CreditHistoryData, CreditHistoryItem } from '../types';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', { value: ResizeObserverMock, configurable: true });
  }
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

const mockUseCreditHistoryList = vi.fn();
let capturedUserSelectProps: UserSelectProps | null = null;

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof CreditsApi>();
  return {
    ...actual,
    useCreditHistoryList: (...args: unknown[]) => mockUseCreditHistoryList(...args),
  };
});

vi.mock('@/components/shared/UserSelect', () => ({
  UserSelect: (props: UserSelectProps) => {
    capturedUserSelectProps = props;
    return (
      <div data-testid={props.testId ?? 'user-select'}>
        <span>{props.value !== null ? `已选:${props.value}` : (props.placeholder ?? '')}</span>
        <button type="button" onClick={() => props.onChange(42)}>
          模拟选用户42
        </button>
        <button type="button" onClick={() => props.onChange(null)}>
          清除选择
        </button>
      </div>
    );
  },
}));

const sampleItems: CreditHistoryItem[] = [
  {
    id: 101,
    user_id: 42,
    username: 'alice',
    action: 'recharge',
    amount: 100,
    balance_after: 1200,
    description: '管理员充值',
    created_at: '2026-12-07T03:02:33.000Z',
  },
  {
    id: 102,
    user_id: 7,
    username: 'bob',
    action: 'use',
    amount: 5,
    balance_after: 95,
    description: null,
    created_at: '2026-12-07T02:58:10.000Z',
  },
  {
    id: 103,
    user_id: 42,
    username: 'alice',
    action: 'refund',
    amount: 2,
    balance_after: 1102,
    description:
      'Session settlement: 9d1e72b4-1234-5678-90ab-cdef12345678 (180s, pre-deducted: 60, actual: 20, extra details for truncation check)',
    created_at: '2026-12-07T02:31:02.000Z',
  },
  {
    id: 104,
    user_id: 77,
    username: null,
    action: 'adjust',
    amount: 3,
    balance_after: 1105,
    description: null,
    created_at: '2026-12-06T01:00:00.000Z',
  },
];

function makeQueryResult(
  overrides: {
    data?: CreditHistoryData;
    isPending?: boolean;
    isFetching?: boolean;
    error?: Error | null;
    refetch?: () => Promise<unknown>;
  } = {}
) {
  return {
    data: overrides.data ?? {
      items: sampleItems,
      total: 45,
      page: 1,
      limit: 20,
      totalPages: 3,
    },
    isPending: overrides.isPending ?? false,
    isFetching: overrides.isFetching ?? false,
    error: overrides.error ?? null,
    refetch: overrides.refetch ?? vi.fn().mockResolvedValue({}),
  };
}

describe('CreditsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedUserSelectProps = null;
    mockUseCreditHistoryList.mockReturnValue(makeQueryResult());
  });

  it('渲染标题、说明、6 列表头以及 4 种类型徽标、彩色变动文字、余额千分位、已删除用户与链接', () => {
    renderWithApp(<CreditsPage />, { route: '/credits' });

    expect(screen.getByRole('heading', { name: '积分明细' })).toBeInTheDocument();
    expect(screen.getByText('全站的积分流水：充值、会话消耗、会话结束退还，按时间倒序')).toBeInTheDocument();
    expect(screen.getByTestId('credits-refresh')).toHaveAttribute('aria-label', '刷新');
    expect(screen.getByTestId('credits-table')).toBeInTheDocument();

    // 确认首屏参数为默认态
    expect(mockUseCreditHistoryList).toHaveBeenCalledWith(
      {
        page: 1,
        pageSize: 20,
        dateRange: 'all',
        sort: 'created_at',
        order: 'desc',
      },
      { enabled: true }
    );

    // 充值行
    const row101 = document.querySelector('[data-row-id="101"]') as HTMLElement;
    expect(row101).toBeTruthy();
    const rechargeBadge = within(row101).getByText('充值');
    expect(rechargeBadge.className).toContain('text-success-text');
    const rechargeAmount = within(row101).getByText('+100');
    expect(rechargeAmount.className).toContain('text-success-text');
    expect(rechargeAmount.className).not.toContain('border');
    expect(within(row101).getByText('1,200')).toBeInTheDocument();
    expect(within(row101).getByText('管理员充值')).toBeInTheDocument();
    const userLink = within(row101).getByTestId('credits-row-user');
    expect(userLink).toHaveTextContent('alice');
    expect(userLink).toHaveAttribute('href', '/users?user=42');
    expect(within(row101).getByText('ID 42')).toBeInTheDocument();

    // 消耗行（中性色徽标 + muted 文字）
    const row102 = document.querySelector('[data-row-id="102"]') as HTMLElement;
    const useBadge = within(row102).getByText('消耗');
    expect(useBadge.className).toContain('text-neutral-text');
    const useAmount = within(row102).getByText('-5');
    expect(useAmount.className).toContain('text-muted-foreground');
    expect(within(row102).getByText('95')).toBeInTheDocument();
    expect(within(row102).getByText('—')).toBeInTheDocument();

    // 退还行（信息色徽标 + 成功色文字）
    const row103 = document.querySelector('[data-row-id="103"]') as HTMLElement;
    const refundBadge = within(row103).getByText('退还');
    expect(refundBadge.className).toContain('text-info-text');
    const refundAmount = within(row103).getByText('+2');
    expect(refundAmount.className).toContain('text-success-text');
    expect(within(row103).getByText('1,102')).toBeInTheDocument();

    // 已删除用户 + 未知类型（不带符号、不带成功色/次要色、无链接）
    const row104 = document.querySelector('[data-row-id="104"]') as HTMLElement;
    expect(within(row104).getByText('已删除的用户（ID 77）')).toBeInTheDocument();
    expect(within(row104).queryByTestId('credits-row-user')).not.toBeInTheDocument();
    const adjustBadge = within(row104).getByText('adjust');
    expect(adjustBadge.className).toContain('text-neutral-text');
    const adjustAmount = within(row104).getByText('3');
    expect(adjustAmount.className).not.toContain('text-success-text');
    expect(adjustAmount.className).not.toContain('text-muted-foreground');
  });

  it('首次加载超过 300ms 显示骨架，错误态显示标题/错误信息并支持重试', async () => {
    vi.useFakeTimers();
    try {
      mockUseCreditHistoryList.mockReturnValue(makeQueryResult({ data: undefined, isPending: true }));
      renderWithApp(<CreditsPage />, { route: '/credits' });
      expect(screen.getByTestId('credits-table-skeleton')).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(350);
      });
      expect(within(screen.getByTestId('credits-table-skeleton')).getByLabelText('加载中')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }

    const refetch = vi.fn().mockResolvedValue({});
    mockUseCreditHistoryList.mockReturnValue(
      makeQueryResult({
        data: undefined,
        isPending: false,
        error: new ApiError(500, '查询失败'),
        refetch,
      })
    );

    const user = userEvent.setup();
    renderWithApp(<CreditsPage />, { route: '/credits' });

    const errorBox = screen.getByTestId('credits-table-error');
    expect(within(errorBox).getByText('积分明细加载失败')).toBeInTheDocument();
    expect(within(errorBox).getByText('查询失败')).toBeInTheDocument();
    await user.click(within(errorBox).getByTestId('error-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('空态区分无筛选与有筛选两种文案和按钮', async () => {
    mockUseCreditHistoryList.mockReturnValue(
      makeQueryResult({
        data: { items: [], total: 0, page: 1, limit: 20, totalPages: 0 },
      })
    );

    const { unmount } = renderWithApp(<CreditsPage />, { route: '/credits' });
    const emptyNoFilter = screen.getByTestId('credits-table-empty');
    expect(within(emptyNoFilter).getByText('还没有积分流水')).toBeInTheDocument();
    expect(within(emptyNoFilter).getByText('用户创建或结束会话后会出现积分流水')).toBeInTheDocument();
    expect(within(emptyNoFilter).queryByRole('button', { name: '清除筛选' })).not.toBeInTheDocument();
    unmount();

    const user = userEvent.setup();
    renderWithApp(<CreditsPage />, { route: '/credits?userId=999999' });
    const emptyWithFilter = screen.getByTestId('credits-table-empty');
    expect(within(emptyWithFilter).getByText('没有符合条件的积分流水')).toBeInTheDocument();
    expect(within(emptyWithFilter).getByText('换一个用户、类型或日期范围试试')).toBeInTheDocument();
    await user.click(within(emptyWithFilter).getByRole('button', { name: '清除筛选' }));

    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        { page: 1, pageSize: 20, dateRange: 'all', sort: 'created_at', order: 'desc' },
        { enabled: true }
      );
    });
  });

  it('正确注入 UserSelect 的 onSearch/onLookup/testId/placeholder，并响应选择与清除', async () => {
    const user = userEvent.setup();
    renderWithApp(<CreditsPage />, { route: '/credits?page=2' });

    expect(capturedUserSelectProps).not.toBeNull();
    expect(capturedUserSelectProps?.testId).toBe('credits-user-select');
    expect(capturedUserSelectProps?.placeholder).toBe('全部用户');
    expect(capturedUserSelectProps?.onSearch).toBe(searchUsers);
    expect(capturedUserSelectProps?.onLookup).toBe(lookupUser);

    await user.click(screen.getByRole('button', { name: '模拟选用户42' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(expect.objectContaining({ userId: 42, page: 1 }), {
        enabled: true,
      });
    });

    await user.click(screen.getByRole('button', { name: '清除选择' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        { page: 1, pageSize: 20, dateRange: 'all', sort: 'created_at', order: 'desc' },
        { enabled: true }
      );
    });
  });

  it('点「时间」表头在 desc 与 asc 之间两态切换并重置页码为 1', async () => {
    const user = userEvent.setup();
    renderWithApp(<CreditsPage />, { route: '/credits?page=2' });

    const timeSortBtn = screen.getByRole('button', { name: '时间' });
    await user.click(timeSortBtn);

    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'created_at', order: 'asc', page: 1 }),
        { enabled: true }
      );
    });

    await user.click(screen.getByRole('button', { name: '时间' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'created_at', order: 'desc', page: 1 }),
        { enabled: true }
      );
    });
  });

  it('自定义日期范围校验：开始日期晚于结束日期时阻断请求并展示错误提示，改回合法后恢复', async () => {
    renderWithApp(<CreditsPage />, {
      route: '/credits?dateRange=custom&startDate=2026-12-01&endDate=2026-12-07',
    });

    const startInput = screen.getByTestId('credits-filter-start') as HTMLInputElement;
    const endInput = screen.getByTestId('credits-filter-end') as HTMLInputElement;
    expect(startInput.value).toBe('2026-12-01');
    expect(endInput.value).toBe('2026-12-07');

    // 开始日期晚于结束日期
    fireEvent.change(startInput, { target: { value: '2026-12-09' } });
    await waitFor(() => {
      expect(screen.getAllByText('开始日期不能晚于结束日期').length).toBeGreaterThanOrEqual(2);
    });
    expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
      expect.objectContaining({ dateRange: 'custom', startDate: '2026-12-09', endDate: '2026-12-07' }),
      { enabled: false }
    );

    // 改回合法日期后恢复
    fireEvent.change(startInput, { target: { value: '2026-12-02' } });
    await waitFor(() => {
      expect(screen.queryByText('开始日期不能晚于结束日期')).not.toBeInTheDocument();
    });
    expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
      expect.objectContaining({ dateRange: 'custom', startDate: '2026-12-02', endDate: '2026-12-07', page: 1 }),
      { enabled: true }
    );
  });

  it('清空自定义开始/结束日期时自动回填合法值', async () => {
    renderWithApp(<CreditsPage />, {
      route: '/credits?dateRange=custom&startDate=2026-12-01&endDate=2026-12-07',
    });

    const startInput = screen.getByTestId('credits-filter-start') as HTMLInputElement;
    fireEvent.change(startInput, { target: { value: '' } });

    await waitFor(() => {
      expect((screen.getByTestId('credits-filter-start') as HTMLInputElement).value).toBe('2026-12-07');
    });
  });

  it('分页、刷新、URL 回填、非法 URL 回落与页码越界自动回第 1 页', async () => {
    const refetch = vi.fn().mockResolvedValue({});
    mockUseCreditHistoryList.mockReturnValue(makeQueryResult({ refetch }));
    const user = userEvent.setup();

    const { unmount } = renderWithApp(<CreditsPage />, {
      route: '/credits?userId=42&action=use&dateRange=week&page=2&pageSize=50',
    });

    expect(mockUseCreditHistoryList).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 42,
        action: 'use',
        dateRange: 'week',
        page: 2,
        pageSize: 50,
      }),
      { enabled: true }
    );

    await user.click(screen.getByTestId('credits-refresh'));
    expect(refetch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('pagination-next'));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 3, pageSize: 50 }), {
        enabled: true,
      });
    });
    unmount();

    // 页码越界自动回第 1 页
    mockUseCreditHistoryList.mockReturnValue(
      makeQueryResult({
        data: { items: [], total: 25, page: 5, limit: 20, totalPages: 2 },
      })
    );
    renderWithApp(<CreditsPage />, { route: '/credits?page=5' });
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }), {
        enabled: true,
      });
    });
  });

  it('行末「更多」菜单包含类型、变动后余额与说明（供窄屏访问）', async () => {
    const user = userEvent.setup();
    renderWithApp(<CreditsPage />, { route: '/credits' });

    const row101 = document.querySelector('[data-row-id="101"]') as HTMLElement;
    const moreBtn = within(row101).getByRole('button', { name: '更多信息' });
    await user.click(moreBtn);

    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('类型')).toBeInTheDocument();
    expect(within(menu).getByText('变动后余额')).toBeInTheDocument();
    expect(within(menu).getByText('说明')).toBeInTheDocument();
    expect(within(menu).getByText('1,200')).toBeInTheDocument();
    expect(within(menu).getByText('管理员充值')).toBeInTheDocument();
  });

  it('类型下拉恰好 4 项，依次选择消耗/充值/退还/全部类型时更新参数并重置页码为 1', async () => {
    const user = userEvent.setup();
    renderWithApp(<CreditsPage />, { route: '/credits?page=2' });

    const actionTrigger = screen.getByTestId('credits-filter-action');
    await user.click(actionTrigger);
    const listbox = await screen.findByRole('listbox');
    const options = within(listbox).getAllByRole('option');
    expect(options.map((el) => el.textContent)).toEqual(['全部类型', '充值', '消耗', '退还']);

    await user.click(within(listbox).getByRole('option', { name: '消耗' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'use', page: 1 }), {
        enabled: true,
      });
    });

    await user.click(screen.getByTestId('credits-filter-action'));
    await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: '充值' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: 'recharge', page: 1 }),
        { enabled: true }
      );
    });

    await user.click(screen.getByTestId('credits-filter-action'));
    await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: '退还' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: 'refund', page: 1 }),
        { enabled: true }
      );
    });

    await user.click(screen.getByTestId('credits-filter-action'));
    await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: '全部类型' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        { page: 1, pageSize: 20, dateRange: 'all', sort: 'created_at', order: 'desc' },
        { enabled: true }
      );
    });
  });

  it('日期范围下拉恰好 6 项，切换昨天/本周/自定义与清除筛选符合预期', async () => {
    const user = userEvent.setup();
    renderWithApp(<CreditsPage />, { route: '/credits' });

    const filterBar = screen.getByTestId('credits-filter-bar');
    expect(within(filterBar).queryByRole('button', { name: '清除筛选' })).not.toBeInTheDocument();

    const rangeBox = screen.getByTestId('credits-filter-range');
    await user.click(within(rangeBox).getByRole('combobox'));
    const rangeListbox = await screen.findByRole('listbox');
    expect(
      within(rangeListbox)
        .getAllByRole('option')
        .map((el) => el.textContent)
    ).toEqual(['全部时间', '今天', '昨天', '本周', '本月', '自定义']);

    await user.click(within(rangeListbox).getByRole('option', { name: '本周' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        expect.objectContaining({ dateRange: 'week', page: 1 }),
        { enabled: true }
      );
    });

    await user.click(within(screen.getByTestId('credits-filter-range')).getByRole('combobox'));
    await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: '昨天' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        expect.objectContaining({ dateRange: 'yesterday', page: 1 }),
        { enabled: true }
      );
    });

    await user.click(within(screen.getByTestId('credits-filter-range')).getByRole('combobox'));
    await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: '自定义' }));
    const startInput = (await screen.findByTestId('credits-filter-start')) as HTMLInputElement;
    const endInput = screen.getByTestId('credits-filter-end') as HTMLInputElement;
    expect(startInput.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(endInput.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // 清空结束日期自动回填为今天
    fireEvent.change(endInput, { target: { value: '' } });
    await waitFor(() => {
      expect((screen.getByTestId('credits-filter-end') as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    // 点击筛选栏的「清除筛选」恢复默认
    await user.click(within(screen.getByTestId('credits-filter-bar')).getByRole('button', { name: '清除筛选' }));
    await waitFor(() => {
      expect(mockUseCreditHistoryList).toHaveBeenLastCalledWith(
        {
          page: 1,
          pageSize: 20,
          dateRange: 'all',
          sort: 'created_at',
          order: 'desc',
        },
        { enabled: true }
      );
    });
  });

  it('非法 URL 参数回落默认态，后台刷新保留旧数据且禁用刷新按钮，429 显示限流提示', () => {
    const { unmount } = renderWithApp(<CreditsPage />, {
      route: '/credits?page=-1&action=xxx&userId=abc&order=sideways&startDate=2026-13-40',
    });
    expect(mockUseCreditHistoryList).toHaveBeenCalledWith(
      {
        page: 1,
        pageSize: 20,
        dateRange: 'all',
        sort: 'created_at',
        order: 'desc',
      },
      { enabled: true }
    );
    unmount();

    mockUseCreditHistoryList.mockReturnValue(makeQueryResult({ isFetching: true, isPending: false }));
    const { unmount: unmountRefetch } = renderWithApp(<CreditsPage />, { route: '/credits' });
    expect(screen.getByTestId('credits-refresh')).toBeDisabled();
    expect(screen.getByTestId('credits-table')).toBeInTheDocument();
    expect(document.querySelector('[data-row-id="101"]')).toBeTruthy();
    unmountRefetch();

    mockUseCreditHistoryList.mockReturnValue(
      makeQueryResult({
        data: undefined,
        isPending: false,
        error: new ApiError(429, '操作过于频繁，请稍后再试'),
      })
    );
    renderWithApp(<CreditsPage />, { route: '/credits' });
    expect(screen.getByText('积分明细加载失败')).toBeInTheDocument();
    expect(screen.getByText('操作过于频繁，请稍后再试')).toBeInTheDocument();
  });
});
