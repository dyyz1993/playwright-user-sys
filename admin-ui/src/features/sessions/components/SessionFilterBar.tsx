import { FilterBar, SearchInput, SelectFilter } from '@/components/shared/FilterBar';
import { UserSelect } from '@/components/shared/UserSelect';
import { lookupUser, searchUsers } from '../api';
import { SESSION_STATUS_OPTIONS } from '../constants';
import type { SessionListParams } from '../schemas';
import type { MachineOption } from '../types';
import { SessionDateRangeFilter } from './SessionDateRangeFilter';

export type SessionFilterBarProps = {
  params: SessionListParams;
  machines: MachineOption[];
  hasFilter: boolean;
  onPatch: (patch: Partial<SessionListParams>) => void;
  onReset: () => void;
};

export function SessionFilterBar({ params, machines, hasFilter, onPatch, onReset }: SessionFilterBarProps) {
  const machineOptions: { value: string | undefined; label: string }[] = [
    { value: undefined, label: '全部机器' },
    ...machines.map((item) => ({ value: item.id, label: item.hostname })),
  ];

  // 如果 URL 里带了机器 ID 但候选里暂时没有，保留一项避免下拉回显空白
  if (params.machine && !machines.some((item) => item.id === params.machine)) {
    machineOptions.push({ value: params.machine, label: params.machine });
  }

  return (
    <FilterBar onReset={hasFilter ? onReset : undefined} testId="session-filter-bar">
      <SearchInput
        value={params.q ?? ''}
        placeholder="搜索会话 ID、用户名、邮箱"
        onChange={(q) => onPatch({ q: q.trim().slice(0, 64) || undefined, page: 1 })}
        testId="session-search"
      />

      <div className="w-full sm:w-48">
        <UserSelect
          value={params.userId ? Number(params.userId) : null}
          onChange={(id) => onPatch({ userId: id === null ? undefined : String(id), page: 1 })}
          placeholder="全部用户"
          onSearch={searchUsers}
          onLookup={lookupUser}
        />
      </div>

      <SelectFilter
        label="机器"
        value={params.machine}
        options={machineOptions}
        onChange={(machine) => onPatch({ machine, page: 1 })}
        testId="session-machine-filter"
      />

      <SelectFilter
        label="状态"
        value={params.status}
        options={SESSION_STATUS_OPTIONS}
        onChange={(status) => onPatch({ status, page: 1 })}
        testId="session-status-filter"
      />

      <SessionDateRangeFilter
        dateRange={params.dateRange}
        startDate={params.startDate}
        endDate={params.endDate}
        onChange={(datePatch) => onPatch({ ...datePatch, page: 1 })}
      />
    </FilterBar>
  );
}
