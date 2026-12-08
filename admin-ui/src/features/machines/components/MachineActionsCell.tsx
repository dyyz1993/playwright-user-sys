import { EllipsisVertical, Eye, HeartPulse, LoaderCircle, Pencil, Power, RotateCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { MachineAction, MachineItem } from '../types';
import { canRestartMachine } from '../utils';

export type MachineActionsCellProps = {
  machine: MachineItem;
  variant?: 'table' | 'card';
  isCheckingHealth?: boolean;
  isMarkingOffline?: boolean;
  onDetail: (machine: MachineItem) => void;
  onEdit: (machine: MachineItem) => void;
  onHealthCheck: (machine: MachineItem) => void;
  onAction: (action: MachineAction, machine: MachineItem) => void;
};

export function MachineActionsCell({
  machine,
  variant = 'table',
  isCheckingHealth = false,
  isMarkingOffline = false,
  onDetail,
  onEdit,
  onHealthCheck,
  onAction,
}: MachineActionsCellProps) {
  const canRestart = canRestartMachine(machine.status);
  const isOffline = machine.status === 'offline';
  const offlineDisabled = isOffline || isMarkingOffline;
  const restartTip = canRestart ? '重启' : '机器未连接，无法重启';
  const healthTip = isCheckingHealth ? '检查中…' : '健康检查';

  const moreMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={variant === 'card' ? 'outline' : 'ghost'}
          size="icon"
          className="h-8 w-8 shrink-0"
          aria-label="更多"
          title="更多"
          data-testid="machine-row-more"
          onClick={(event) => event.stopPropagation()}
        >
          <EllipsisVertical aria-hidden className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
        <DropdownMenuItem data-testid="machine-menu-edit" onSelect={() => onEdit(machine)}>
          <Pencil aria-hidden className="h-3.5 w-3.5" />
          编辑
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="machine-menu-offline"
          disabled={offlineDisabled}
          title={isOffline ? '这台机器已是离线状态' : undefined}
          onSelect={() => {
            if (!offlineDisabled) onAction('offline', machine);
          }}
        >
          <Power aria-hidden className="h-3.5 w-3.5" />
          标记离线
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="machine-menu-delete"
          variant="destructive"
          onSelect={() => onAction('delete', machine)}
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (variant === 'card') {
    return (
      <div className="flex flex-wrap items-center gap-2 pt-1" onClick={(event) => event.stopPropagation()}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8"
          onClick={(event) => {
            event.stopPropagation();
            onDetail(machine);
          }}
        >
          <Eye aria-hidden className="h-3.5 w-3.5" />
          详情
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8"
          disabled={!canRestart}
          title={restartTip}
          data-testid="machine-row-restart"
          onClick={(event) => {
            event.stopPropagation();
            onAction('restart', machine);
          }}
        >
          <RotateCw aria-hidden className="h-3.5 w-3.5" />
          重启
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8"
          disabled={isCheckingHealth}
          title={healthTip}
          data-testid="machine-row-health"
          onClick={(event) => {
            event.stopPropagation();
            onHealthCheck(machine);
          }}
        >
          {isCheckingHealth ? (
            <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <HeartPulse aria-hidden className="h-3.5 w-3.5" />
          )}
          健康检查
        </Button>
        {moreMenu}
      </div>
    );
  }

  return (
    <div className="flex items-center justify-end gap-0.5" onClick={(event) => event.stopPropagation()}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label="详情"
            onClick={(event) => {
              event.stopPropagation();
              onDetail(machine);
            }}
          >
            <Eye aria-hidden className="h-3.5 w-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>详情</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label="重启"
              title={restartTip}
              disabled={!canRestart}
              data-testid="machine-row-restart"
              onClick={(event) => {
                event.stopPropagation();
                onAction('restart', machine);
              }}
            >
              <RotateCw aria-hidden className="h-3.5 w-3.5" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{restartTip}</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label="健康检查"
              title={healthTip}
              disabled={isCheckingHealth}
              data-testid="machine-row-health"
              onClick={(event) => {
                event.stopPropagation();
                onHealthCheck(machine);
              }}
            >
              {isCheckingHealth ? (
                <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <HeartPulse aria-hidden className="h-3.5 w-3.5" />
              )}
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{healthTip}</TooltipContent>
      </Tooltip>

      {moreMenu}
    </div>
  );
}
