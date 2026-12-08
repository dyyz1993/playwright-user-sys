import { UserRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { roleView } from '@/lib/status-labels';
import type { LogListItem } from '../types';

export type LogOperatorCellProps = {
  log: LogListItem;
};

export function LogOperatorCell({ log }: LogOperatorCellProps) {
  if (!log.username) {
    return (
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <span
          aria-hidden="true"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-neutral-text"
        >
          <UserRound className="h-3.5 w-3.5" />
        </span>
        <span className="max-w-28 truncate sm:max-w-none">已删除的用户（ID {log.admin_id}）</span>
      </div>
    );
  }

  const badge = log.role ? roleView(log.role) : null;

  return (
    <div className="flex flex-wrap items-center gap-1">
      <UserAvatar username={log.username} size="sm" />
      <Link
        to={`/users?user=${log.admin_id}`}
        onClick={(event) => event.stopPropagation()}
        className="max-w-20 truncate font-medium text-primary hover:underline sm:max-w-none"
      >
        {log.username}
      </Link>
      {badge ? <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge> : null}
    </div>
  );
}
