import { Coins, EllipsisVertical, FlaskConical, Pencil, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatDateTime, formatNumber } from '@/lib/format';
import { roleView, userStatusView } from '@/lib/status-labels';
import type { UserListItem } from '../types';

export type UserMobileCardProps = {
  user: UserListItem;
  selected: boolean;
  onSelectChange: (checked: boolean) => void;
  onRowClick: (user: UserListItem) => void;
  onRecharge: (user: UserListItem) => void;
  onEdit: (user: UserListItem) => void;
  onDelete: (user: UserListItem) => void;
};

export function UserMobileCard({
  user,
  selected,
  onSelectChange,
  onRowClick,
  onRecharge,
  onEdit,
  onDelete,
}: UserMobileCardProps) {
  const role = roleView(user.role);
  const status = userStatusView(user.status);
  const isAdmin = user.role === 'admin';

  return (
    /* 卡片本身不再挂 role="button" / tabIndex：里面本来就有勾选框、按钮和菜单，
       嵌套交互控件是 axe nested-interactive；键盘入口由下面的「查看详情」按钮承担，
       鼠标点卡片其余区域打开详情的行为保留 */
    <div onClick={() => onRowClick(user)} className="space-y-2.5 rounded-md">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div onClick={(event) => event.stopPropagation()}>
            <Checkbox
              checked={selected}
              onCheckedChange={(val) => onSelectChange(val === true)}
              aria-label="选择此行"
            />
          </div>
          <UserAvatar username={user.username} size="sm" />
          <span className="truncate text-sm font-medium text-foreground">{user.username}</span>
        </div>
        <StatusBadge tone={role.tone}>{role.label}</StatusBadge>
      </div>

      <p className="truncate text-xs text-muted-foreground">{user.email ?? '—'}</p>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
        <span className="text-muted-foreground">
          积分 <span className="font-mono font-medium tabular-nums text-foreground">{formatNumber(user.credits)}</span>
        </span>
      </div>

      <p className="text-xs text-muted-foreground tabular-nums">{formatDateTime(user.created_at)}</p>

      <div className="flex flex-wrap items-center gap-1.5 pt-1" onClick={(event) => event.stopPropagation()}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1 px-2.5 text-xs"
          aria-label={`查看 ${user.username} 详情`}
          data-testid="user-row-view"
          onClick={() => onRowClick(user)}
        >
          详情
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1 px-2.5 text-xs"
          aria-label={`给 ${user.username} 充值`}
          data-testid="user-row-recharge"
          onClick={() => onRecharge(user)}
        >
          <Coins aria-hidden className="h-3.5 w-3.5" />
          充值
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1 px-2.5 text-xs"
          aria-label={`编辑 ${user.username}`}
          data-testid="user-row-edit"
          onClick={() => onEdit(user)}
        >
          <Pencil aria-hidden className="h-3.5 w-3.5" />
          编辑
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1 px-2.5 text-xs text-destructive-text hover:text-destructive-text"
          aria-label={`删除 ${user.username}`}
          data-testid="user-row-delete"
          disabled={isAdmin}
          title={isAdmin ? '不能删除管理员账号' : undefined}
          onClick={() => onDelete(user)}
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          删除
        </Button>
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
              <EllipsisVertical aria-hidden className="h-4 w-4" />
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
    </div>
  );
}
