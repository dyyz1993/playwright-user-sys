import { CloudIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { formatNumber } from '@/lib/format';
import { formatCloudDuration, formatCloudMoney } from '../utils';
import type { CloudAccountStat } from '../types';

export type CloudAccountsCardProps = {
  accounts: CloudAccountStat[] | undefined;
  currency: string;
  /** 当前流水筛选的账号（高亮 + 再点取消） */
  activeUserId?: number;
  onAccountClick: (userId: number) => void;
};

/** ⑤ 按账号：点用户名 → 流水按这个账号筛（一点生效，再点取消） */
export function CloudAccountsCard({ accounts, currency, activeUserId, onAccountClick }: CloudAccountsCardProps) {
  const items = accounts ?? [];
  return (
    <div data-testid="cloud-accounts" className="space-y-2">
      <p className="text-sm font-medium text-foreground">按账号</p>
      {items.length === 0 ? (
        <div className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm text-muted-foreground">
          <CloudIcon aria-hidden className="h-4 w-4" />
          区间内没有云端会话
        </div>
      ) : (
        <ul className="divide-y divide-border rounded-lg border bg-card">
          {items.map((item) => {
            const active = activeUserId === item.userId;
            return (
              <li key={item.userId} data-testid="cloud-account-row" data-user-id={item.userId}>
                <button
                  type="button"
                  aria-pressed={active}
                  className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onAccountClick(item.userId)}
                >
                  <UserAvatar username={item.username ?? `#${item.userId}`} size="sm" />
                  <span className="min-w-0 flex-1 truncate">
                    {item.username ?? `用户 ${item.userId}`}
                    <span className="ml-1 text-xs text-muted-foreground">
                      <Link
                        to={`/users?user=${item.userId}`}
                        tabIndex={-1}
                        className="text-info-text hover:underline"
                        aria-label={`打开用户 ${item.username ?? item.userId} 的详情`}
                      >
                        ID {item.userId}
                      </Link>
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {formatNumber(item.sessions)} 个 · {formatCloudDuration(item.seconds)} ·{' '}
                    {formatCloudMoney(item.estimatedCost, currency)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
