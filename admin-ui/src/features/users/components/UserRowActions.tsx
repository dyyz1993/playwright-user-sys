import { Coins, EllipsisVertical, FlaskConical, Pencil, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { UserListItem } from '../types';

export type UserRowActionsProps = {
  user: UserListItem;
  onRecharge: (user: UserListItem) => void;
  onEdit: (user: UserListItem) => void;
  onDelete: (user: UserListItem) => void;
};

export function UserRowActions({ user, onRecharge, onEdit, onDelete }: UserRowActionsProps) {
  const isAdmin = user.role === 'admin';

  return (
    <div className="inline-flex items-center justify-end gap-0.5" onClick={(event) => event.stopPropagation()}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={`给 ${user.username} 充值`}
            data-testid="user-row-recharge"
            onClick={() => onRecharge(user)}
          >
            <Coins aria-hidden className="h-3.5 w-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>充值</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={`编辑 ${user.username}`}
            data-testid="user-row-edit"
            onClick={() => onEdit(user)}
          >
            <Pencil aria-hidden className="h-3.5 w-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>编辑</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" tabIndex={isAdmin ? 0 : undefined}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-destructive-text disabled:pointer-events-none"
              aria-label={`删除 ${user.username}`}
              data-testid="user-row-delete"
              disabled={isAdmin}
              onClick={() => onDelete(user)}
            >
              <Trash2 aria-hidden className="h-3.5 w-3.5" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{isAdmin ? '不能删除管理员账号' : '删除'}</TooltipContent>
      </Tooltip>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label="更多操作"
            data-testid="user-row-more"
          >
            <EllipsisVertical aria-hidden className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild>
            <Link
              to={`/playground?user=${user.id}`}
              data-testid="user-row-playground"
              className="flex items-center gap-2"
            >
              <FlaskConical aria-hidden className="h-4 w-4" />在 API Playground 中使用
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
