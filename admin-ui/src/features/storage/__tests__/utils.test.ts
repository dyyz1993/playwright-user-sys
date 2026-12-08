import { describe, expect, it } from 'vitest';
import {
  buildCleanupSummary,
  buildMachineDistribution,
  computeStorageTotalPages,
  formatCleanupExpiredToast,
  formatCleanupUserNames,
  toStorageListQuery,
} from '../utils';

describe('toStorageListQuery', () => {
  it('q 为空时不传 search，且把 sort/order/pageSize 映射为接口字段', () => {
    expect(
      toStorageListQuery({
        page: 1,
        pageSize: 20,
        q: undefined,
        sort: 'totalSize',
        order: 'desc',
      })
    ).toEqual({
      page: 1,
      limit: 20,
      search: undefined,
      sortBy: 'totalSize',
      sortOrder: 'desc',
    });

    expect(
      toStorageListQuery({
        page: 2,
        pageSize: 50,
        q: '',
        sort: 'username',
        order: 'asc',
      })
    ).toEqual({
      page: 2,
      limit: 50,
      search: undefined,
      sortBy: 'username',
      sortOrder: 'asc',
    });
  });

  it('q 非空时透传为 search', () => {
    expect(
      toStorageListQuery({
        page: 1,
        pageSize: 10,
        q: 'alice',
        sort: 'sharedSize',
        order: 'asc',
      })
    ).toEqual({
      page: 1,
      limit: 10,
      search: 'alice',
      sortBy: 'sharedSize',
      sortOrder: 'asc',
    });
  });
});

describe('computeStorageTotalPages', () => {
  it('正确计算总页数且最小为 1', () => {
    expect(computeStorageTotalPages(0, 20)).toBe(1);
    expect(computeStorageTotalPages(21, 20)).toBe(2);
    expect(computeStorageTotalPages(20, 20)).toBe(1);
    expect(computeStorageTotalPages(100, 20)).toBe(5);
  });
});

describe('buildCleanupSummary', () => {
  it('汇总文字、未释放提示、多行复制文本与可选提示', () => {
    const summary = buildCleanupSummary(3, {
      cleanedUsers: 2,
      freedSpace: 1912602624,
      details: [
        { userId: 9, username: 'carol', freedSpace: 1610612736 },
        { userId: 10, username: 'dave', freedSpace: 301989888 },
      ],
      activeSkipped: [{ userId: 11, username: 'erin' }],
      skippedMachines: [{ machineId: 'edge-node-01', machineName: 'edge-node-01' }],
    });

    expect(summary.isEmpty).toBe(false);
    expect(summary.title).toBe('清理完成');
    expect(summary.summaryText).toBe('已清理 2 个用户，释放 1.8 GB');
    expect(summary.unfreedCount).toBe(1);
    expect(summary.unfreedNote).toBe(
      '另有 1 个用户没有释放出空间：可能本来就没有这类数据，也可能清理失败，请刷新后核对'
    );
    expect(summary.activeSkippedNote).toBe('erin 有进行中的会话，会话数据没有清理');
    expect(summary.skippedMachinesNote).toBe('1 台机器不在线，没有清理到：edge-node-01');
    expect(summary.copyText).toBe('carol\t1.5 GB\ndave\t288.0 MB\n合计 2 个用户，释放 1.8 GB');
  });

  it('全部选中用户都释放出空间且无可选提示时返回 null', () => {
    const summary = buildCleanupSummary(1, {
      cleanedUsers: 1,
      freedSpace: 1048576,
      details: [{ userId: 9, username: 'carol', freedSpace: 1048576 }],
    });

    expect(summary.unfreedCount).toBe(0);
    expect(summary.unfreedNote).toBeNull();
    expect(summary.activeSkippedNote).toBeNull();
    expect(summary.skippedMachinesNote).toBeNull();
  });

  it('可选数组为空时返回 null', () => {
    const summary = buildCleanupSummary(2, {
      cleanedUsers: 2,
      freedSpace: 2048,
      details: [
        { userId: 1, username: 'a', freedSpace: 1024 },
        { userId: 2, username: 'b', freedSpace: 1024 },
      ],
      activeSkipped: [],
      skippedMachines: [],
    });

    expect(summary.activeSkippedNote).toBeNull();
    expect(summary.skippedMachinesNote).toBeNull();
  });

  it('cleanedUsers 为 0 时返回无数据标题与文案', () => {
    const summary = buildCleanupSummary(2, {
      cleanedUsers: 0,
      freedSpace: 0,
      details: [],
    });

    expect(summary.isEmpty).toBe(true);
    expect(summary.title).toBe('没有可清理的数据');
    expect(summary.summaryText).toBe('所选 2 个用户没有释放出空间');
    expect(summary.unfreedNote).toBeNull();
  });
});

describe('buildMachineDistribution', () => {
  it('字段缺失或空数组返回 null', () => {
    expect(buildMachineDistribution(undefined)).toBeNull();
    expect(buildMachineDistribution([])).toBeNull();
  });

  it('只有 1 台机器时返回 single', () => {
    const machine = { machineId: 'gpu-node-01', machineName: 'gpu-node-01', sessionsSize: 0, sharedSize: 1024 };
    expect(buildMachineDistribution([machine])).toEqual({ kind: 'single', machine });
  });

  it('2 台及以上机器时返回 multiple 且 count 等于长度', () => {
    const machines = [
      { machineId: 'gpu-node-01', machineName: 'gpu-node-01', sessionsSize: 100, sharedSize: 200 },
      { machineId: 'gpu-node-02', machineName: 'gpu-node-02', sessionsSize: 300, sharedSize: 400 },
    ];
    expect(buildMachineDistribution(machines)).toEqual({
      kind: 'multiple',
      machines,
      count: 2,
    });
  });
});

describe('formatCleanupUserNames', () => {
  it('5 个及以内全部列出，超过 5 个截断并附总数', () => {
    expect(formatCleanupUserNames([{ username: 'carol' }, { username: 'dave' }])).toBe('carol、dave');
    expect(
      formatCleanupUserNames([
        { username: 'u1' },
        { username: 'u2' },
        { username: 'u3' },
        { username: 'u4' },
        { username: 'u5' },
        { username: 'u6' },
      ])
    ).toBe('u1、u2、u3、u4、u5、… 等 6 个');
  });
});

describe('formatCleanupExpiredToast', () => {
  it('有删除时返回 success，含不在线机器时拼在同一句话', () => {
    expect(formatCleanupExpiredToast(30, { deletedCount: 3, freedSpace: 3221225472 })).toEqual({
      tone: 'success',
      message: '已清理 3 个目录，释放 3.0 GB',
    });

    expect(
      formatCleanupExpiredToast(30, {
        deletedCount: 3,
        freedSpace: 210763776,
        skippedMachines: [{ machineId: 'edge-node-01', machineName: 'edge-node-01' }],
      })
    ).toEqual({
      tone: 'success',
      message: '已清理 3 个目录，释放 201.0 MB；1 台机器不在线，未清理',
    });
  });

  it('无删除时返回 info 文案', () => {
    expect(formatCleanupExpiredToast(7, { deletedCount: 0, freedSpace: 0 })).toEqual({
      tone: 'info',
      message: '没有找到超过 7 天的共享数据',
    });
  });
});
