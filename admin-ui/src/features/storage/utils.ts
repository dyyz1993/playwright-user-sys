import { formatBytes } from '@/lib/format';
import type {
  CleanupExpiredResult,
  CleanupResult,
  CleanupSummary,
  MachineDistribution,
  StorageListParams,
  StorageListQuery,
  StorageUserMachine,
} from './types';

export function toStorageListQuery(params: StorageListParams): StorageListQuery {
  return {
    page: params.page,
    limit: params.pageSize,
    search: params.q || undefined,
    sortBy: params.sort,
    sortOrder: params.order,
  };
}

/** 接口不返回 totalPages，前端按 total / limit 计算；无数据时返回 1 避免「第 1 / 0 页」 */
export function computeStorageTotalPages(total: number, limit: number): number {
  return Math.max(1, Math.ceil(total / Math.max(1, limit)));
}

/** 机器分布视图模型：字段缺失或为空 → null；1 台 → single；≥ 2 台 → multiple */
export function buildMachineDistribution(machines?: StorageUserMachine[]): MachineDistribution {
  if (!machines || machines.length === 0) return null;
  if (machines.length === 1) {
    const first = machines[0];
    return first ? { kind: 'single', machine: first } : null;
  }
  return { kind: 'multiple', machines, count: machines.length };
}

export function formatCleanupUserNames(users: readonly { username: string }[]): string {
  const head = users
    .slice(0, 5)
    .map((u) => u.username)
    .join('、');
  return users.length > 5 ? `${head}、… 等 ${users.length} 个` : head;
}

export function buildCleanupSummary(selectedCount: number, result: CleanupResult): CleanupSummary {
  const isEmpty = result.cleanedUsers === 0;
  const freedText = formatBytes(result.freedSpace);
  const title = isEmpty ? '没有可清理的数据' : '清理完成';
  const summaryText = isEmpty
    ? `所选 ${selectedCount} 个用户没有释放出空间`
    : `已清理 ${result.cleanedUsers} 个用户，释放 ${freedText}`;

  const unfreedCount = Math.max(0, selectedCount - result.cleanedUsers);
  const unfreedNote =
    !isEmpty && unfreedCount > 0
      ? `另有 ${unfreedCount} 个用户没有释放出空间：可能本来就没有这类数据，也可能清理失败，请刷新后核对`
      : null;

  const activeSkippedNote =
    result.activeSkipped && result.activeSkipped.length > 0
      ? `${result.activeSkipped.map((item) => item.username).join('、')} 有进行中的会话，会话数据没有清理`
      : null;

  const skippedMachinesNote =
    result.skippedMachines && result.skippedMachines.length > 0
      ? `${result.skippedMachines.length} 台机器不在线，没有清理到：${result.skippedMachines
          .map((item) => item.machineName)
          .join('、')}`
      : null;

  const copyLines = result.details.map((item) => `${item.username}\t${formatBytes(item.freedSpace)}`);
  copyLines.push(`合计 ${result.cleanedUsers} 个用户，释放 ${freedText}`);

  return {
    isEmpty,
    title,
    summaryText,
    unfreedCount,
    unfreedNote,
    activeSkippedNote,
    skippedMachinesNote,
    copyText: copyLines.join('\n'),
  };
}

export function formatCleanupExpiredToast(
  days: number,
  result: CleanupExpiredResult
): { tone: 'success' | 'info'; message: string } {
  if (result.deletedCount > 0) {
    const base = `已清理 ${result.deletedCount} 个目录，释放 ${formatBytes(result.freedSpace)}`;
    const offlineCount = result.skippedMachines?.length ?? 0;
    const message = offlineCount > 0 ? `${base}；${offlineCount} 台机器不在线，未清理` : base;
    return { tone: 'success', message };
  }
  return { tone: 'info', message: `没有找到超过 ${days} 天的共享数据` };
}
