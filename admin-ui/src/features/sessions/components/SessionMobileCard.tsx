import { RelativeTime } from '@/components/shared/RelativeTime';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Checkbox } from '@/components/ui/checkbox';
import { formatDateTime, formatDuration, formatNumber, shortId } from '@/lib/format';
import { sessionStatusView } from '@/lib/status-labels';
import type { SessionItem } from '../types';
import { getSessionLastActivity, getSessionMachineDisplay } from '../utils';
import { IconCopyButton } from './IconCopyButton';
import { SessionActionsCell } from './SessionActionsCell';

export type SessionMobileCardProps = {
  session: SessionItem;
  checked: boolean;
  onToggleChecked: (id: string, checked: boolean) => void;
  managerUrl: string | null | undefined;
  onInspect: (session: SessionItem) => void;
  onRequestRelease: (session: SessionItem) => void;
};

export function SessionMobileCard({
  session,
  checked,
  onToggleChecked,
  managerUrl,
  onInspect,
  onRequestRelease,
}: SessionMobileCardProps) {
  const statusView = sessionStatusView(session.status);
  const machine = getSessionMachineDisplay(session);

  return (
    <div className="space-y-2" onClick={() => onInspect(session)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center"
            onClick={(event) => event.stopPropagation()}
          >
            <Checkbox
              checked={checked}
              onCheckedChange={(value) => onToggleChecked(session.id, value === true)}
              aria-label="选择此行"
            />
          </span>
          <span className="truncate font-mono text-xs font-medium text-foreground" title={session.id}>
            {shortId(session.id)}
          </span>
          <IconCopyButton value={session.id} label="复制会话 ID" />
        </div>
        <StatusBadge tone={statusView.tone}>{statusView.label}</StatusBadge>
      </div>

      <div className="flex items-center gap-2 pl-1 text-sm">
        <UserAvatar username={session.username} size="sm" />
        <span className={session.username ? 'truncate font-medium' : 'truncate text-muted-foreground'}>
          {session.username || '已删除用户'}
        </span>
      </div>

      <div className="space-y-0.5 pl-1 text-xs text-muted-foreground">
        <p>
          机器 {machine.text} · 时长 {formatDuration(session.duration)} · 积分 {formatNumber(session.credits_used)}
        </p>
        <p>
          最后活动 <RelativeTime value={getSessionLastActivity(session)} />
        </p>
        <p className="font-mono">{formatDateTime(session.created_at)}</p>
      </div>

      <div className="pt-1 pl-1">
        <SessionActionsCell
          session={session}
          managerUrl={managerUrl}
          onInspect={onInspect}
          onRequestRelease={onRequestRelease}
          compact
        />
      </div>
    </div>
  );
}
