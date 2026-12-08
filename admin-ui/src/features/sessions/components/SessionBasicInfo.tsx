import { Cable, ImageOff, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { KeyValueList } from '@/components/shared/KeyValueList';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { formatDateTime, formatDuration, formatNumber, shortId } from '@/lib/format';
import { sessionStatusView } from '@/lib/status-labels';
import type { SessionDetail } from '../types';
import { buildConnectionInfo, canOpenViewer, isSafeScreenshotUrl } from '../utils';
import { IconCopyButton } from './IconCopyButton';

export type SessionBasicInfoProps = {
  session: SessionDetail;
  managerUrl: string | null | undefined;
  onNavigateToUser: (userId: number) => void;
  onNavigateToMachine: (machineId: string) => void;
};

function ConnectionRow({
  label,
  displayValue,
  copyValue,
  copyLabel,
  testId,
}: {
  label: string;
  displayValue: string | null;
  copyValue: string | null;
  copyLabel: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="flex items-start justify-between gap-2 border-b py-2 last:border-b-0 last:pb-0 first:pt-0"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="break-all font-mono text-xs text-foreground">{displayValue ?? '—'}</p>
      </div>
      {displayValue && copyValue ? <IconCopyButton value={copyValue} label={copyLabel} /> : null}
    </div>
  );
}

export function SessionBasicInfo({
  session,
  managerUrl,
  onNavigateToUser,
  onNavigateToMachine,
}: SessionBasicInfoProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const statusView = sessionStatusView(session.status);
  const showConnection = canOpenViewer(session.status);
  const conn = showConnection ? buildConnectionInfo(session, managerUrl) : null;
  const screenshotUrl = isSafeScreenshotUrl(session.screenshot_url) ? session.screenshot_url : null;

  const machineValue = !session.machine_id ? (
    <span className="text-muted-foreground">未分配</span>
  ) : (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to={`/machines?machine=${encodeURIComponent(session.machine_id)}`}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onNavigateToMachine(session.machine_id ?? '');
          }}
          className="inline-flex min-h-6 items-center text-primary hover:underline"
        >
          {session.machine_name || '机器已删除'}
        </Link>
        <Link
          to={`/machines?machine=${encodeURIComponent(session.machine_id)}`}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onNavigateToMachine(session.machine_id ?? '');
          }}
          className="inline-flex min-h-6 items-center text-xs text-primary hover:underline"
        >
          查看机器
        </Link>
      </div>
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <span>机器 ID</span>
        <span className="font-mono text-foreground" title={session.machine_id}>
          {shortId(session.machine_id)}
        </span>
        <IconCopyButton value={session.machine_id} label="复制机器 ID" />
      </div>
    </div>
  );

  const userValue = (
    <div className="flex flex-wrap items-center gap-1.5">
      <UserAvatar username={session.username} size="sm" />
      <Link
        to={`/users?user=${session.user_id}`}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onNavigateToUser(session.user_id);
        }}
        className="inline-flex min-h-6 items-center text-primary hover:underline"
      >
        {session.username || '已删除用户'}
      </Link>
      <span className="text-xs text-muted-foreground">ID {session.user_id}</span>
    </div>
  );

  const items = [
    {
      label: '会话 ID',
      value: (
        <div className="flex items-start gap-1">
          <span className="break-all font-mono text-xs">{session.id}</span>
          <IconCopyButton value={session.id} label="复制会话 ID" />
        </div>
      ),
    },
    {
      label: '状态',
      value: <StatusBadge tone={statusView.tone}>{statusView.label}</StatusBadge>,
    },
    { label: '用户', value: userValue },
    { label: '机器', value: machineValue },
    { label: '会话端口', value: session.port !== null ? String(session.port) : '—' },
    { label: '创建时间', value: formatDateTime(session.created_at) },
    { label: '开始时间', value: formatDateTime(session.start_time) },
    { label: '结束时间', value: formatDateTime(session.end_time) },
    { label: '时长', value: formatDuration(session.duration) },
    { label: '已用积分', value: <span className="tabular-nums">{formatNumber(session.credits_used)}</span> },
    { label: '最后活动', value: formatDateTime(session.last_activity) },
  ];

  return (
    <div className="space-y-5">
      <KeyValueList items={items} />

      {showConnection && conn ? (
        <section className="space-y-2 border-t pt-4" data-testid="session-connection-info">
          <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <Cable aria-hidden className="h-4 w-4 text-muted-foreground" />
            连接信息
          </h3>
          <div className="rounded-lg border bg-muted/30 px-3 py-2">
            <ConnectionRow
              label="WebSocket 连接地址"
              displayValue={conn.wsUrl}
              copyValue={conn.wsUrl}
              copyLabel="复制 WebSocket 地址"
              testId="session-conn-ws"
            />
            <ConnectionRow
              label="HTTP 代理地址"
              displayValue={conn.httpProxyUrl}
              copyValue={conn.httpProxyUrl}
              copyLabel="复制 HTTP 代理地址"
              testId="session-conn-http"
            />
            <ConnectionRow
              label="API 端点"
              displayValue={conn.apiEndpointDisplay}
              copyValue={conn.apiEndpointCopy}
              copyLabel="复制 API 端点"
              testId="session-conn-api"
            />
            <ConnectionRow
              label="机器 IP"
              displayValue={conn.machineIp}
              copyValue={conn.machineIp}
              copyLabel="复制机器 IP"
            />
            <ConnectionRow
              label="代理端口"
              displayValue={conn.proxyPort}
              copyValue={conn.proxyPort}
              copyLabel="复制代理端口"
            />
            <ConnectionRow
              label="会话端口"
              displayValue={conn.sessionPort}
              copyValue={conn.sessionPort}
              copyLabel="复制会话端口"
            />
          </div>
        </section>
      ) : null}

      {session.error_message ? (
        <Alert>
          <TriangleAlert aria-hidden className="h-4 w-4" />
          <AlertTitle>错误信息</AlertTitle>
          <AlertDescription className="break-words text-foreground">{session.error_message}</AlertDescription>
        </Alert>
      ) : null}

      {screenshotUrl ? (
        <section className="space-y-2 border-t pt-4">
          <h3 className="text-sm font-medium text-foreground">浏览器截图</h3>
          {imgFailed ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/30 py-8 text-xs text-muted-foreground">
              <ImageOff aria-hidden className="h-8 w-8" />
              <span>截图不可用</span>
            </div>
          ) : (
            <a
              href={screenshotUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="block overflow-hidden rounded-lg border bg-muted/20"
            >
              <img
                src={screenshotUrl}
                alt="会话截图"
                loading="lazy"
                onError={() => setImgFailed(true)}
                className="max-h-60 w-full object-contain"
              />
            </a>
          )}
        </section>
      ) : null}
    </div>
  );
}
