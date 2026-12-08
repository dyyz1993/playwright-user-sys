import { HeartPulse, LoaderCircle, RefreshCw, TriangleAlert, Unplug } from 'lucide-react';
import { KeyValueList } from '@/components/shared/KeyValueList';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { formatDateTime, formatPercent } from '@/lib/format';
import { healthCheckView } from '@/lib/status-labels';
import { cn } from '@/lib/utils';
import type { HealthCheckResult } from '../types';

export type MachineHealthPanelProps = {
  result?: HealthCheckResult;
  error?: string | null;
  isChecking?: boolean;
  onCheck: () => void;
};

export function MachineHealthPanel({ result, error, isChecking = false, onCheck }: MachineHealthPanelProps) {
  const statusView = result ? healthCheckView(result.status) : null;
  const loadSummary = result?.systemInfo
    ? `CPU ${formatPercent(result.systemInfo.cpuUsage)} · 内存 ${formatPercent(result.systemInfo.memoryUsage)} · 磁盘 ${formatPercent(result.systemInfo.diskUsage)}`
    : '—';

  return (
    <section data-testid="machine-health-panel" className="space-y-3 border-t pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <HeartPulse aria-hidden className="h-4 w-4 text-muted-foreground" />
          健康检查
        </h3>
        {!error ? (
          <Button type="button" variant="outline" size="sm" disabled={isChecking} onClick={onCheck}>
            {isChecking ? (
              <>
                <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                检查中…
              </>
            ) : result ? (
              <>
                <RefreshCw aria-hidden className="h-4 w-4" />
                重新检查
              </>
            ) : (
              '立即检查'
            )}
          </Button>
        ) : null}
      </div>

      {error ? (
        <Alert>
          <TriangleAlert aria-hidden className="h-4 w-4" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-foreground">
            <span>健康检查请求失败：{error}</span>
            <Button type="button" variant="outline" size="sm" disabled={isChecking} onClick={onCheck}>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {!error && !result && !isChecking ? <p className="text-sm text-muted-foreground">尚未检查</p> : null}

      {result && statusView ? (
        <div className={cn('space-y-3', isChecking && 'opacity-60')}>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusBadge tone={statusView.tone}>{statusView.label}</StatusBadge>
            <span>检查于 {formatDateTime(result.checkedAt)}</span>
          </div>
          <KeyValueList
            items={[
              {
                label: 'gRPC 连接',
                value: result.grpcConnected ? (
                  '已连接'
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <Unplug aria-hidden className="h-4 w-4 text-muted-foreground" />
                    未连接
                  </span>
                ),
              },
              {
                label: '响应时间',
                value:
                  typeof result.responseTime === 'number' && Number.isFinite(result.responseTime)
                    ? `${result.responseTime} 毫秒`
                    : '—',
              },
              {
                label: '活跃实例',
                value:
                  typeof result.activeInstances === 'number' && Number.isFinite(result.activeInstances)
                    ? String(result.activeInstances)
                    : '—',
              },
              {
                label: '检查时负载',
                value: loadSummary,
              },
              {
                label: '错误原因',
                value: result.error ? <span className="text-foreground">{result.error}</span> : '—',
              },
            ]}
          />
        </div>
      ) : null}
    </section>
  );
}
