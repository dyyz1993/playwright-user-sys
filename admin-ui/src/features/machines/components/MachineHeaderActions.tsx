import { EllipsisVertical, HeartPulse, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type MachineHeaderActionsProps = {
  isFetching: boolean;
  checkAllDisabled: boolean;
  checkAllDisabledReason?: string;
  onCreate: () => void;
  onRefresh: () => void;
  onCheckAll: () => void;
};

export function MachineHeaderActions({
  isFetching,
  checkAllDisabled,
  checkAllDisabledReason,
  onCreate,
  onRefresh,
  onCheckAll,
}: MachineHeaderActionsProps) {
  return (
    <>
      <Button type="button" onClick={onCreate} data-testid="machine-create">
        <Plus aria-hidden className="h-4 w-4" />
        新增机器
      </Button>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="刷新"
            disabled={isFetching}
            onClick={onRefresh}
            data-testid="machine-refresh"
          >
            <RefreshCw aria-hidden className={cn('h-4 w-4', isFetching && 'animate-spin')} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>刷新</TooltipContent>
      </Tooltip>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="更多"
            title="更多"
            data-testid="machine-title-more"
          >
            <EllipsisVertical aria-hidden className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            data-testid="machine-menu-check-all"
            disabled={checkAllDisabled}
            title={checkAllDisabledReason}
            onSelect={() => {
              if (!checkAllDisabled) onCheckAll();
            }}
          >
            <HeartPulse aria-hidden className="h-4 w-4" />
            检查全部机器
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
