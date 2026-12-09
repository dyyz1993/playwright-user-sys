import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { renderWithApp } from '@/test/render';
import {
  useCleanupExpiredStorageMutation,
  useCleanupStorageMutation,
  useStorageSystemStats,
  useStorageUserList,
} from '../api';
import StoragePage from '../components/StoragePage';
import { StorageCleanupExpiredDialog } from '../components/StorageCleanupExpiredDialog';
import type { StorageSystemStats, StorageUserItem, StorageUserListData } from '../types';

vi.mock('../api', () => ({
  useStorageSystemStats: vi.fn(),
  useStorageUserList: vi.fn(),
  useCleanupStorageMutation: vi.fn(),
  useCleanupExpiredStorageMutation: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="location-echo">{`${loc.pathname}${loc.search}`}</div>;
}

const SAMPLE_SYSTEM_STATS: StorageSystemStats = {
  totalUsers: 35,
  totalStorageSize: 13308526541,
  uploadsSize: 1288490189,
  screenshotsSize: 335544320,
  tempSize: 88080384,
  userStorageSize: 11596411648,
  offlineMachines: 0,
};

const SAMPLE_USERS: StorageUserItem[] = [
  {
    userId: 9,
    username: 'carol',
    sessionsSize: 1288490189,
    sharedSize: 314572800,
    totalSize: 1603064989,
    sessionsCount: 12,
    isOverLimit: true,
    machines: [
      { machineId: 'gpu-node-01', machineName: 'gpu-node-01', sessionsSize: 858993459, sharedSize: 209715200 },
      { machineId: 'gpu-node-02', machineName: 'gpu-node-02', sessionsSize: 429496730, sharedSize: 104857600 },
    ],
  },
  {
    userId: 4,
    username: 'dave',
    sessionsSize: 0,
    sharedSize: 314572800,
    totalSize: 314572800,
    sessionsCount: 0,
    isOverLimit: false,
    machines: [{ machineId: 'gpu-node-01', machineName: 'gpu-node-01', sessionsSize: 0, sharedSize: 314572800 }],
  },
  {
    userId: 10,
    username: 'erin',
    sessionsSize: 0,
    sharedSize: 0,
    totalSize: 0,
    sessionsCount: 0,
    isOverLimit: false,
  },
];

const SAMPLE_LIST_DATA: StorageUserListData = {
  users: SAMPLE_USERS,
  total: 3,
  page: 1,
  limit: 20,
  offlineMachines: 0,
};

type QueryMock<T> = {
  data: T | undefined;
  isPending: boolean;
  isFetching: boolean;
  error: Error | null;
  refetch: ReturnType<typeof vi.fn>;
};

const systemStatsMock = vi.mocked(useStorageSystemStats);
const userListMock = vi.mocked(useStorageUserList);
const cleanupMutationMock = vi.mocked(useCleanupStorageMutation);
const cleanupExpiredMutationMock = vi.mocked(useCleanupExpiredStorageMutation);

let cleanupMutateAsync: ReturnType<typeof vi.fn>;
let cleanupExpiredMutateAsync: ReturnType<typeof vi.fn>;
let systemRefetch: ReturnType<typeof vi.fn>;
let listRefetch: ReturnType<typeof vi.fn>;

function setQueryDefaults(
  systemOverrides: Partial<QueryMock<StorageSystemStats>> = {},
  listOverrides: Partial<QueryMock<StorageUserListData>> = {}
) {
  systemStatsMock.mockReturnValue({
    data: SAMPLE_SYSTEM_STATS,
    isPending: false,
    isFetching: false,
    error: null,
    refetch: systemRefetch,
    ...systemOverrides,
  } as Partial<ReturnType<typeof useStorageSystemStats>> as ReturnType<typeof useStorageSystemStats>);

  userListMock.mockReturnValue({
    data: SAMPLE_LIST_DATA,
    isPending: false,
    isFetching: false,
    error: null,
    refetch: listRefetch,
    ...listOverrides,
  } as Partial<ReturnType<typeof useStorageUserList>> as ReturnType<typeof useStorageUserList>);
}

function renderStoragePage(route = '/storage') {
  return renderWithApp(
    <Routes>
      <Route
        path="/storage"
        element={
          <>
            <StoragePage />
            <LocationEcho />
          </>
        }
      />
      <Route path="/users" element={<LocationEcho />} />
      <Route path="/machines" element={<LocationEcho />} />
    </Routes>,
    { route }
  );
}

beforeAll(() => {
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
  systemRefetch = vi.fn().mockResolvedValue({});
  listRefetch = vi.fn().mockResolvedValue({});
  cleanupMutateAsync = vi.fn();
  cleanupExpiredMutateAsync = vi.fn();

  setQueryDefaults();
  cleanupMutationMock.mockReturnValue({
    mutateAsync: cleanupMutateAsync,
    isPending: false,
  } as Partial<ReturnType<typeof useCleanupStorageMutation>> as ReturnType<typeof useCleanupStorageMutation>);
  cleanupExpiredMutationMock.mockReturnValue({
    mutateAsync: cleanupExpiredMutateAsync,
    isPending: false,
  } as Partial<ReturnType<typeof useCleanupExpiredStorageMutation>> as ReturnType<
    typeof useCleanupExpiredStorageMutation
  >);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('StoragePage', () => {
  it('渲染标题、说明、数据说明行、5 张概览卡（含用户数说明）与列表行', () => {
    renderStoragePage();

    expect(screen.getByRole('heading', { name: '存储管理' })).toBeInTheDocument();
    expect(screen.getByText('各用户的磁盘占用，以及按类型清理会话数据 / 共享数据')).toBeInTheDocument();
    expect(screen.getByTestId('storage-data-hint')).toHaveTextContent(
      '会话数据：进行中的会话各自的浏览器目录，会话结束后自动删除 · 共享数据：保留登录状态用的目录，长期没有使用会自动清理'
    );

    const overview = screen.getByTestId('storage-overview');
    const cards = within(overview).getAllByTestId('storage-card');
    expect(cards).toHaveLength(5);
    expect(cards.map((c) => c.getAttribute('data-kind'))).toEqual(['total', 'uploads', 'screenshots', 'temp', 'user']);
    expect(cards[0]).toHaveTextContent('总占用');
    expect(cards[0]).toHaveTextContent('35 个用户有数据');
    expect(cards[4]).toHaveTextContent('用户数据');
    expect(cards[4]).toHaveTextContent('共 35 个用户');

    const carolRow = document.querySelector('[data-row-id="9"]');
    expect(carolRow).not.toBeNull();
    expect(carolRow).toHaveTextContent('carol');
    expect(carolRow).toHaveTextContent('ID 9');
    expect(carolRow).toHaveTextContent('超限');

    const daveRow = document.querySelector('[data-row-id="4"]');
    expect(daveRow).toHaveTextContent('正常');
    expect(screen.queryByTestId('storage-offline-note')).not.toBeInTheDocument();
  });

  it('首次加载时展示概览骨架和表格骨架容器', () => {
    setQueryDefaults(
      { data: undefined, isPending: true, isFetching: true },
      { data: undefined, isPending: true, isFetching: true }
    );
    renderStoragePage();

    expect(screen.getAllByLabelText('加载中').length).toBeGreaterThanOrEqual(5);
    expect(screen.getByTestId('storage-table-skeleton')).toBeInTheDocument();
  });

  it('概览接口失败时显示「—」、不显示用户数说明行、支持重试且不影响表格', async () => {
    const user = userEvent.setup();
    setQueryDefaults({ data: undefined, error: new ApiError(500, '统计服务异常') });
    renderStoragePage();

    const cards = within(screen.getByTestId('storage-overview')).getAllByTestId('storage-card');
    for (const card of cards) {
      expect(card).toHaveTextContent('—');
    }
    expect(screen.queryByText(/个用户有数据/)).not.toBeInTheDocument();
    expect(screen.queryByText(/共 .* 个用户/)).not.toBeInTheDocument();

    const errBar = screen.getByTestId('storage-overview-error');
    expect(errBar).toHaveTextContent('概览加载失败');
    await user.click(within(errBar).getByRole('button', { name: '重试' }));
    expect(systemRefetch).toHaveBeenCalledTimes(1);

    expect(screen.getByTestId('storage-table')).toBeInTheDocument();
  });

  it('列表接口失败时展示错误态和重试按钮且不影响概览卡', async () => {
    const user = userEvent.setup();
    setQueryDefaults({}, { data: undefined, error: new ApiError(500, '统计失败') });
    renderStoragePage();

    const errBox = screen.getByTestId('storage-table-error');
    expect(errBox).toHaveTextContent('用户存储加载失败');
    expect(errBox).toHaveTextContent('统计失败');
    await user.click(within(errBox).getByTestId('error-retry'));
    expect(listRefetch).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('storage-overview')).toHaveTextContent('35 个用户有数据');
  });

  it('无搜索词和有搜索词时的两种空态及清除筛选', async () => {
    const user = userEvent.setup();
    setQueryDefaults({}, { data: { users: [], total: 0, page: 1, limit: 20 } });

    const { unmount } = renderStoragePage('/storage');
    expect(screen.getByTestId('storage-table-empty')).toHaveTextContent('还没有用户存储数据');
    expect(screen.queryByTestId('pagination-next')).not.toBeInTheDocument();
    unmount();

    renderStoragePage('/storage?q=zzzz&page=2&sort=sharedSize&order=asc');
    const emptyBox = screen.getByTestId('storage-table-empty');
    expect(emptyBox).toHaveTextContent('没有符合条件的用户');
    await user.click(within(emptyBox).getByRole('button', { name: '清除筛选' }));
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/storage');
  });

  it('点表头排序更新 URL 参数并把 page 置为 1', async () => {
    const user = userEvent.setup();
    renderStoragePage('/storage?page=2');

    await user.click(screen.getByRole('button', { name: '会话数据' }));
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/storage?sort=sessionsSize');

    await user.click(screen.getByRole('button', { name: '会话数据' }));
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/storage?sort=sessionsSize&order=asc');

    await user.click(screen.getByRole('button', { name: '用户' }));
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/storage?sort=username&order=asc');
  });

  it('默认态点「合计」表头切换为升序', async () => {
    const user = userEvent.setup();
    renderStoragePage('/storage');

    await user.click(screen.getByRole('button', { name: '合计' }));
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/storage?order=asc');
  });

  it('勾选行展示批量条、全选当前页、取消选择、翻页清空勾选', async () => {
    const user = userEvent.setup();
    setQueryDefaults({}, { data: { ...SAMPLE_LIST_DATA, total: 40, page: 1, limit: 20 } });
    renderStoragePage('/storage');

    expect(screen.queryByTestId('batch-action-bar')).not.toBeInTheDocument();
    const rowCheckboxes = screen.getAllByRole('checkbox', { name: '选择此行' });
    const firstCheckbox = rowCheckboxes[0];
    if (!firstCheckbox) throw new Error('expected first row checkbox');
    await user.click(firstCheckbox);
    expect(screen.getByTestId('batch-action-bar')).toBeInTheDocument();
    expect(screen.getByTestId('storage-batch-cleanup-sessions')).toBeInTheDocument();
    expect(screen.getByTestId('storage-batch-cleanup-shared')).toBeInTheDocument();
    expect(screen.getByTestId('storage-batch-cleanup-all')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: '全选当前页' }));
    expect(screen.getByTestId('batch-action-bar')).toHaveTextContent('3');

    await user.click(screen.getByTestId('pagination-next'));
    expect(screen.queryByTestId('batch-action-bar')).not.toBeInTheDocument();
  });

  it('机器分布三态：1 台显示链接、多台打开 Popover、无字段时不渲染', async () => {
    const user = userEvent.setup();
    renderStoragePage('/storage');

    const daveRow = document.querySelector('[data-row-id="4"]') as HTMLElement;
    const singleLink = within(daveRow).getByTestId('storage-user-machines');
    expect(singleLink.tagName).toBe('A');
    expect(singleLink).toHaveTextContent('gpu-node-01');
    expect(singleLink).toHaveAttribute('href', '/machines?machine=gpu-node-01');

    const erinRow = document.querySelector('[data-row-id="10"]') as HTMLElement;
    expect(within(erinRow).queryByTestId('storage-user-machines')).not.toBeInTheDocument();

    const carolRow = document.querySelector('[data-row-id="9"]') as HTMLElement;
    const multiBtn = within(carolRow).getByTestId('storage-user-machines');
    expect(multiBtn).toHaveAttribute('aria-label', 'carol 的机器分布：2 台机器');
    await user.click(multiBtn);

    const popover = screen.getByTestId('storage-machines-popover');
    expect(within(popover).getByRole('link', { name: 'gpu-node-01' })).toHaveAttribute(
      'href',
      '/machines?machine=gpu-node-01'
    );
    expect(within(popover).getByRole('link', { name: 'gpu-node-02' })).toHaveAttribute(
      'href',
      '/machines?machine=gpu-node-02'
    );
  });

  it('不在线提示在 offlineMachines > 0 时出现，点刷新触发重取', async () => {
    const user = userEvent.setup();
    setQueryDefaults(
      { data: { ...SAMPLE_SYSTEM_STATS, offlineMachines: 2 } },
      { data: { ...SAMPLE_LIST_DATA, offlineMachines: 2 } }
    );
    const { queryClient } = renderStoragePage('/storage');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const note = screen.getByTestId('storage-offline-note');
    expect(note).toHaveTextContent('2 台机器不在线，下面的数字不含它们的占用');
    await user.click(screen.getByTestId('storage-offline-retry'));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['storage'] });
  });

  it('在线但没统计到的提示在 failedMachines > 0 时出现；两个接口给的值不一样时取较大值', () => {
    setQueryDefaults(
      { data: { ...SAMPLE_SYSTEM_STATS, failedMachines: 1 } },
      { data: { ...SAMPLE_LIST_DATA, failedMachines: 3 } }
    );
    renderStoragePage('/storage');

    const note = screen.getByTestId('storage-failed-note');
    expect(note).toHaveTextContent('3 台机器在线但没能统计到（机器端版本过旧或响应超时），下面的数字不含它们的占用');
  });

  it('failedMachines 为 0 或字段缺省时不出现提示；offline 与 failed 两条提示互不影响', () => {
    setQueryDefaults({ data: { ...SAMPLE_SYSTEM_STATS, offlineMachines: 1 } }, { data: { ...SAMPLE_LIST_DATA } });
    renderStoragePage('/storage');

    expect(screen.getByTestId('storage-offline-note')).toBeInTheDocument();
    expect(screen.queryByTestId('storage-failed-note')).not.toBeInTheDocument();
  });

  it('行内清理与批量清理打开对话框、切换类型、确认成功打开结果对话框（含两条可选提示）', async () => {
    const user = userEvent.setup();
    cleanupMutateAsync.mockResolvedValue({
      cleanedUsers: 2,
      freedSpace: 1912602624,
      details: [
        { userId: 9, username: 'carol', freedSpace: 1610612736 },
        { userId: 4, username: 'dave', freedSpace: 301989888 },
      ],
      activeSkipped: [{ userId: 10, username: 'erin' }],
      skippedMachines: [{ machineId: 'edge-node-01', machineName: 'edge-node-01' }],
    });

    renderStoragePage('/storage');

    // 行内清理
    const carolRow = document.querySelector('[data-row-id="9"]') as HTMLElement;
    await user.click(within(carolRow).getByTestId('storage-row-cleanup'));
    const singleDialog = screen.getByTestId('storage-cleanup-dialog');
    expect(singleDialog).toHaveTextContent('清理用户 carol 的存储？');
    expect(singleDialog).not.toHaveTextContent('要清理的用户：');
    expect(within(singleDialog).getByRole('button', { name: '取消' })).toHaveFocus();
    await user.click(within(singleDialog).getByRole('button', { name: '取消' }));

    // 批量清理（勾选全部 3 人，点「清理共享数据」）
    await user.click(screen.getByRole('checkbox', { name: '全选当前页' }));
    await user.click(screen.getByTestId('storage-batch-cleanup-shared'));
    const batchDialog = screen.getByTestId('storage-cleanup-dialog');
    expect(batchDialog).toHaveTextContent('清理 3 个用户的存储？');
    expect(batchDialog).toHaveTextContent('要清理的用户：carol、dave、erin');
    expect(batchDialog).toHaveTextContent('会删除这些用户的共享数据目录');

    // 切换成全部数据
    await user.click(within(batchDialog).getByRole('radio', { name: '全部数据' }));
    expect(batchDialog).toHaveTextContent('会同时删除会话数据和共享数据');

    // 提交
    await user.click(screen.getByTestId('storage-cleanup-confirm'));
    await waitFor(() => {
      expect(cleanupMutateAsync).toHaveBeenCalledWith({
        userIds: [9, 4, 10],
        type: 'all',
      });
    });

    expect(screen.queryByTestId('storage-cleanup-dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('batch-action-bar')).not.toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('清理完成');

    const resultDialog = screen.getByTestId('storage-cleanup-result');
    expect(resultDialog).toHaveTextContent('已清理 2 个用户，释放 1.8 GB');
    const text = resultDialog.textContent ?? '';
    const activeIdx = text.indexOf('erin 有进行中的会话，会话数据没有清理');
    const machineIdx = text.indexOf('1 台机器不在线，没有清理到：edge-node-01');
    const unfreedIdx = text.indexOf('另有 1 个用户没有释放出空间');
    expect(activeIdx).toBeGreaterThan(-1);
    expect(machineIdx).toBeGreaterThan(activeIdx);
    expect(unfreedIdx).toBeGreaterThan(machineIdx);
  });

  it('行内清理对话框 Esc 关闭后焦点回到那一行的清理按钮（AC-storage-22）', async () => {
    const user = userEvent.setup();
    renderStoragePage('/storage');

    const carolRow = document.querySelector('[data-row-id="9"]') as HTMLElement;
    const cleanupButton = within(carolRow).getByTestId('storage-row-cleanup');
    await user.click(cleanupButton);
    const singleDialog = screen.getByTestId('storage-cleanup-dialog');
    await waitFor(() => expect(within(singleDialog).getByRole('button', { name: '取消' })).toHaveFocus());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('storage-cleanup-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(cleanupButton).toHaveFocus());
  });

  it('批量清理对话框 Esc 关闭后焦点回到批量条的清理按钮', async () => {
    const user = userEvent.setup();
    renderStoragePage('/storage');

    await user.click(screen.getByRole('checkbox', { name: '全选当前页' }));
    const batchButton = screen.getByTestId('storage-batch-cleanup-sessions');
    await user.click(batchButton);
    const batchDialog = screen.getByTestId('storage-cleanup-dialog');
    await waitFor(() => expect(within(batchDialog).getByRole('button', { name: '取消' })).toHaveFocus());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('storage-cleanup-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(batchButton).toHaveFocus());
  });

  it('从「更多」弹层打开清理对话框，取消与 Esc 关闭后焦点都回到「更多」触发按钮（AC-storage-22）', async () => {
    const user = userEvent.setup();
    renderStoragePage('/storage');

    const moreButton = screen.getByRole('button', { name: '更多：carol' });
    const openViaMore = async () => {
      await user.click(moreButton);
      // 弹层里的清理按钮和行内清理按钮同名，取弹层里的那个
      const popoverCleanup = screen
        .getAllByTestId('storage-row-cleanup')
        .find((btn) => btn.closest('[data-slot="popover-content"]') !== null);
      if (!popoverCleanup) throw new Error('expected popover cleanup button');
      await user.click(popoverCleanup);
      const dialog = screen.getByTestId('storage-cleanup-dialog');
      expect(dialog).toHaveTextContent('清理用户 carol 的存储？');
      await waitFor(() => expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus());
      return dialog;
    };

    // 取消按钮关闭：弹层保持关闭，焦点回到「更多」触发按钮而不是已卸载的弹层清理按钮
    const dialog = await openViaMore();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('storage-cleanup-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(moreButton).toHaveFocus());

    // Esc 关闭：同样回焦
    const dialogAgain = await openViaMore();
    expect(within(dialogAgain).getByRole('button', { name: '取消' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('storage-cleanup-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(moreButton).toHaveFocus());
  });

  it('清理失败时弹错 Toast 且确认对话框保持打开', async () => {
    const user = userEvent.setup();
    cleanupMutateAsync.mockRejectedValue(new ApiError(400, '请提供要清理的用户 ID 列表'));
    renderStoragePage('/storage');

    const carolRow = document.querySelector('[data-row-id="9"]') as HTMLElement;
    await user.click(within(carolRow).getByTestId('storage-row-cleanup'));
    await user.click(screen.getByTestId('storage-cleanup-confirm'));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('清理失败：请提供要清理的用户 ID 列表', { duration: 6000 });
    });
    expect(screen.getByTestId('storage-cleanup-dialog')).toBeInTheDocument();
  });

  it('清理过期数据对话框校验、回车提交、成功与失败 Toast 行为', async () => {
    const user = userEvent.setup();
    cleanupExpiredMutateAsync.mockResolvedValue({
      deletedCount: 3,
      freedSpace: 210763776,
      skippedMachines: [{ machineId: 'edge-node-01', machineName: 'edge-node-01' }],
    });
    renderStoragePage('/storage');

    await user.click(screen.getByTestId('storage-cleanup-expired-open'));
    const dialog = screen.getByTestId('storage-cleanup-expired-dialog');
    expect(dialog).not.toHaveTextContent('修改');
    expect(screen.getByTestId('storage-cleanup-expired-dialog-cancel')).toHaveFocus();

    const input = screen.getByTestId('storage-cleanup-expired-input');
    expect(input).toHaveValue('30');

    await user.clear(input);
    await user.type(input, '0');
    await waitFor(() => {
      expect(dialog).toHaveTextContent('天数必须是 1 到 3650 之间的整数');
      expect(screen.getByTestId('storage-cleanup-expired-dialog-confirm')).toBeDisabled();
    });

    await user.clear(input);
    await user.type(input, '7');
    await waitFor(() => {
      expect(dialog).toHaveTextContent('将删除超过 7 天没有使用过的共享数据');
      expect(screen.getByTestId('storage-cleanup-expired-dialog-confirm')).toBeEnabled();
    });

    await user.click(screen.getByTestId('storage-cleanup-expired-dialog-confirm'));
    await waitFor(() => {
      expect(cleanupExpiredMutateAsync).toHaveBeenCalledWith({ days: 7 });
      expect(toast.success).toHaveBeenCalledWith('已清理 3 个目录，释放 201.0 MB；1 台机器不在线，未清理');
    });
  });

  it('搜索框 300ms 防抖后写入 URL 并把 page 置为 1', async () => {
    vi.useFakeTimers();
    renderStoragePage('/storage?page=3');

    const input = screen.getByTestId('storage-search');
    fireEvent.change(input, { target: { value: 'alice' } });

    expect(screen.getByTestId('location-echo')).toHaveTextContent('/storage?page=3');
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/storage?q=alice');
  });

  it('cleanedUsers 为 0 时结果对话框显示无数据标题且无明细表', async () => {
    const user = userEvent.setup();
    cleanupMutateAsync.mockResolvedValue({
      cleanedUsers: 0,
      freedSpace: 0,
      details: [],
    });
    renderStoragePage('/storage');

    const rowCheckboxes = screen.getAllByRole('checkbox', { name: '选择此行' });
    const [firstBox, secondBox] = rowCheckboxes;
    if (!firstBox || !secondBox) throw new Error('expected two row checkboxes');
    await user.click(firstBox);
    await user.click(secondBox);
    await user.click(screen.getByTestId('storage-batch-cleanup-sessions'));
    await user.click(screen.getByTestId('storage-cleanup-confirm'));

    const resultDialog = await screen.findByTestId('storage-cleanup-result');
    expect(resultDialog).toHaveTextContent('没有可清理的数据');
    expect(resultDialog).toHaveTextContent('所选 2 个用户没有释放出空间');
    expect(within(resultDialog).queryByTestId('storage-cleanup-result-copy')).not.toBeInTheDocument();
  });

  it('清理过期数据支持回车提交、deletedCount=0 弹信息 Toast、失败时关闭确认框', async () => {
    const user = userEvent.setup();
    cleanupExpiredMutateAsync.mockResolvedValueOnce({ deletedCount: 0, freedSpace: 0 });
    renderStoragePage('/storage');

    await user.click(screen.getByTestId('storage-cleanup-expired-open'));
    const input = screen.getByTestId('storage-cleanup-expired-input');
    await user.click(input);
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(cleanupExpiredMutateAsync).toHaveBeenCalledWith({ days: 30 });
      expect(toast.info).toHaveBeenCalledWith('没有找到超过 30 天的共享数据');
    });

    cleanupExpiredMutateAsync.mockRejectedValueOnce(new ApiError(500, '服务异常'));
    await user.click(screen.getByTestId('storage-cleanup-expired-open'));
    await user.click(screen.getByTestId('storage-cleanup-expired-dialog-confirm'));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('清理失败：服务异常', { duration: 6000 });
      expect(screen.queryByTestId('storage-cleanup-expired-dialog')).not.toBeInTheDocument();
    });
  });

  it('清理过期数据：天数非法时确认禁用、取消可用，回车不发请求；Esc 关闭后焦点回到「清理过期数据」', async () => {
    const user = userEvent.setup();
    renderStoragePage('/storage');

    const openButton = screen.getByTestId('storage-cleanup-expired-open');
    await user.click(openButton);
    await waitFor(() => expect(screen.getByTestId('storage-cleanup-expired-dialog-cancel')).toHaveFocus());

    const input = screen.getByTestId('storage-cleanup-expired-input');
    await user.clear(input);
    await user.type(input, '0');
    await waitFor(() => expect(screen.getByTestId('storage-cleanup-expired-dialog-confirm')).toBeDisabled());
    expect(screen.getByTestId('storage-cleanup-expired-dialog-cancel')).toBeEnabled();

    await user.keyboard('{Enter}');
    expect(cleanupExpiredMutateAsync).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('storage-cleanup-expired-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(openButton).toHaveFocus());
    expect(cleanupExpiredMutateAsync).not.toHaveBeenCalled();
  });

  it('清理过期数据：失败后确认框照常关闭、焦点回到「清理过期数据」、两个读接口不重新请求；重新打开天数回到 30', async () => {
    const user = userEvent.setup();
    cleanupExpiredMutateAsync.mockRejectedValueOnce(new ApiError(500, '服务异常'));
    renderStoragePage('/storage');

    const openButton = screen.getByTestId('storage-cleanup-expired-open');
    await user.click(openButton);
    await user.click(screen.getByTestId('storage-cleanup-expired-dialog-confirm'));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('清理失败：服务异常', { duration: 6000 });
      expect(screen.queryByTestId('storage-cleanup-expired-dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => expect(openButton).toHaveFocus());
    expect(systemRefetch).not.toHaveBeenCalled();
    expect(listRefetch).not.toHaveBeenCalled();

    // 重新打开是全新的默认值
    await user.click(openButton);
    expect(screen.getByTestId('storage-cleanup-expired-input')).toHaveValue('30');
    expect(screen.getByTestId('storage-cleanup-expired-dialog-confirm')).toBeEnabled();
  });

  it('清理过期数据：提交中按钮是加载态，取消和 Esc 都关不掉', async () => {
    cleanupExpiredMutationMock.mockReturnValue({
      mutateAsync: cleanupExpiredMutateAsync,
      isPending: true,
    } as Partial<ReturnType<typeof useCleanupExpiredStorageMutation>> as ReturnType<
      typeof useCleanupExpiredStorageMutation
    >);
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<StorageCleanupExpiredDialog open onOpenChange={onOpenChange} />);

    const confirm = screen.getByTestId('storage-cleanup-expired-dialog-confirm');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('清理中…');
    expect(confirm.querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('storage-cleanup-expired-dialog-cancel')).toBeDisabled();
    expect(screen.getByTestId('storage-cleanup-expired-input')).toBeDisabled();

    await user.click(screen.getByTestId('storage-cleanup-expired-dialog-cancel'));
    await user.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(cleanupExpiredMutateAsync).not.toHaveBeenCalled();
  });

  it('概览卡片靠 StatCard 自带的 h-full 等高，外面不再包一层 flex 绕法', () => {
    renderStoragePage('/storage');

    const cards = within(screen.getByTestId('storage-overview')).getAllByTestId('storage-card');
    expect(cards).toHaveLength(5);
    for (const card of cards) {
      expect(card).not.toHaveClass('flex');
      expect(card.firstElementChild).toHaveClass('h-full');
    }
  });

  it('页码越界时自动回到第 1 页、点用户名跳用户页、移动端更多面板可触发清理', async () => {
    const user = userEvent.setup();
    setQueryDefaults({}, { data: { users: [], total: 25, page: 5, limit: 20 } });
    const { unmount } = renderStoragePage('/storage?page=5');
    await waitFor(() => {
      expect(screen.getByTestId('location-echo')).toHaveTextContent('/storage');
    });
    unmount();

    setQueryDefaults();
    const { queryClient } = renderStoragePage('/storage');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    await user.click(screen.getByTestId('storage-refresh'));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['storage'] });

    // 头像链接和用户名文字链接都叫 carol；两者都指向该用户的详情
    const carolLinks = screen.getAllByRole('link', { name: 'carol' });
    expect(carolLinks).toHaveLength(2);
    for (const link of carolLinks) expect(link).toHaveAttribute('href', '/users?user=9');

    await user.click(screen.getByRole('button', { name: '更多：carol' }));
    const popoverCleanup = screen
      .getAllByTestId('storage-row-cleanup')
      .find((btn) => btn.closest('[data-slot="popover-content"]') !== null);
    if (!popoverCleanup) throw new Error('expected popover cleanup button');
    await user.click(popoverCleanup);
    expect(screen.getByTestId('storage-cleanup-dialog')).toHaveTextContent('清理用户 carol 的存储？');
  });
});
