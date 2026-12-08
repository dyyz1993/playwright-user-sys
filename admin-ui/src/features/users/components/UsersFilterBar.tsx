import { RefreshCw } from 'lucide-react';
import { FilterBar, SearchInput, SelectFilter } from '@/components/shared/FilterBar';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { ROLE_OPTIONS, STATUS_OPTIONS } from '../constants';
import type { UserListParams } from '../schemas';

export type UsersFilterBarProps = {
  params: UserListParams;
  hasActiveFilters: boolean;
  isRefreshing: boolean;
  onSearchChange: (q: string) => void;
  onRoleChange: (role: UserListParams['role']) => void;
  onStatusChange: (status: UserListParams['status']) => void;
  onReset: () => void;
  onRefresh: () => void;
};

export function UsersFilterBar({
  params,
  hasActiveFilters,
  isRefreshing,
  onSearchChange,
  onRoleChange,
  onStatusChange,
  onReset,
  onRefresh,
}: UsersFilterBarProps) {
  return (
    <TooltipProvider>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <FilterBar onReset={hasActiveFilters ? onReset : undefined}>
            <SearchInput
              value={params.q ?? ''}
              placeholder="搜索用户名或邮箱"
              onChange={onSearchChange}
              testId="users-search"
            />
            <SelectFilter
              label="角色"
              value={params.role}
              options={ROLE_OPTIONS}
              onChange={onRoleChange}
              testId="users-role-filter"
            />
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <div className="min-w-0 flex-1 sm:flex-none">
                <SelectFilter
                  label="状态"
                  value={params.status}
                  options={STATUS_OPTIONS}
                  onChange={onStatusChange}
                  testId="users-status-filter"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-9 w-9 shrink-0 sm:hidden"
                disabled={isRefreshing}
                onClick={onRefresh}
                aria-label="刷新"
              >
                <RefreshCw aria-hidden className={cn('h-4 w-4', isRefreshing && 'animate-spin')} />
              </Button>
            </div>
          </FilterBar>
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="hidden h-9 w-9 shrink-0 sm:inline-flex"
              disabled={isRefreshing}
              onClick={onRefresh}
              aria-label="刷新"
              data-testid="users-refresh"
            >
              <RefreshCw aria-hidden className={cn('h-4 w-4', isRefreshing && 'animate-spin')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>刷新</TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}
