import { CircleCheck, CircleX, LoaderCircle, Plug } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/shared/ErrorState';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { sendPlaygroundRequest, TEST_CONNECTION_TARGETS } from '../api';
import { NO_API_KEY_HINT } from '../constants';
import { formatTestConnectionResult, type TestConnectionLine } from '../utils';
import { HintButton } from './HintButton';
import { IconCopyButton } from './IconCopyButton';

export type EnvInfoCardProps = {
  /** 加载中或加载失败时四行的值都是 null */
  apiBaseUrl: string | null;
  wsUrl: string | null;
  grpcPort: number | null;
  proxyPort: number | null;
  loading: boolean;
  error: boolean;
  /** 后端没有配置对外地址（managerUrl 为空），按当前访问地址显示 */
  managerUrlMissing: boolean;
  apiKey: string | null;
  onRetry: () => void;
};

type EnvRowKind = 'api-base-url' | 'ws-url' | 'grpc-port' | 'proxy-port';
type EnvRow = { kind: EnvRowKind; label: string; value: string | null };

/** 复制按钮是纯图标，可读名称是「复制{标签}」：CopyButton 的文字只留给读屏软件 */
function RowCopyButton({ value, label }: { value: string; label: string }) {
  return <IconCopyButton value={value} label={`复制 ${label}`} testId="playground-env-copy" />;
}

/** 4 行连接信息 +「测试连接」 */
export function EnvInfoCard({
  apiBaseUrl,
  wsUrl,
  grpcPort,
  proxyPort,
  loading,
  error,
  managerUrlMissing,
  apiKey,
  onRetry,
}: EnvInfoCardProps) {
  const [results, setResults] = useState<TestConnectionLine[]>([]);
  const [testing, setTesting] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const rows: EnvRow[] = [
    { kind: 'api-base-url', label: 'API Base URL', value: apiBaseUrl },
    { kind: 'ws-url', label: 'WS 连接地址', value: wsUrl },
    { kind: 'grpc-port', label: 'gRPC 端口', value: grpcPort === null ? null : String(grpcPort) },
    { kind: 'proxy-port', label: '代理端口', value: proxyPort === null ? null : String(proxyPort) },
  ];

  // 测试连接：并行发三个请求，逐项显示结果
  const handleTest = async () => {
    if (!apiKey || apiBaseUrl === null || testing) return;
    setTesting(true);
    try {
      const responses = await Promise.all(
        TEST_CONNECTION_TARGETS.map((target) => sendPlaygroundRequest({ spec: target.spec, apiBaseUrl, apiKey }))
      );
      if (mountedRef.current) {
        setResults(
          responses.map((response, index) => formatTestConnectionResult(TEST_CONNECTION_TARGETS[index], response))
        );
      }
    } catch {
      if (mountedRef.current) toast.error('测试连接失败，请重试');
    } finally {
      if (mountedRef.current) setTesting(false);
    }
  };

  return (
    <Card data-testid="playground-env-card" className="min-w-0 gap-4 py-5">
      <CardHeader>
        <h2 className="text-base font-semibold text-foreground">环境信息</h2>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="divide-y divide-border">
          {rows.map((row) => (
            <div
              key={row.kind}
              data-testid="playground-env-row"
              data-kind={row.kind}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
            >
              <span className="w-full shrink-0 text-sm text-muted-foreground sm:w-28">{row.label}</span>
              {loading ? (
                <Skeleton className="h-5 w-40" />
              ) : (
                <code
                  title={row.value ?? undefined}
                  className="min-w-0 flex-1 truncate font-mono text-sm text-foreground"
                >
                  {row.value ?? '—'}
                </code>
              )}
              {row.value ? <RowCopyButton value={row.value} label={row.label} /> : null}
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <HintButton
            variant="outline"
            size="sm"
            className="h-8"
            data-testid="playground-test-connection"
            disabled={!apiKey || apiBaseUrl === null || testing}
            disabledHint={apiKey ? undefined : NO_API_KEY_HINT}
            onClick={() => void handleTest()}
          >
            {testing ? <LoaderCircle aria-hidden className="animate-spin" /> : <Plug aria-hidden />}
            {testing ? '测试中…' : '测试连接'}
          </HintButton>

          {results.length > 0 ? (
            <div data-testid="playground-test-result" className="grid gap-0.5 text-xs">
              {TEST_CONNECTION_TARGETS.map((target, index) => {
                const line = results[index];
                if (!line) return null;
                return (
                  <div key={target.id} className="flex items-center gap-1.5">
                    {line.ok ? (
                      <CircleCheck aria-hidden className="h-3.5 w-3.5 shrink-0 text-success-text" />
                    ) : (
                      <CircleX aria-hidden className="h-3.5 w-3.5 shrink-0 text-destructive-text" />
                    )}
                    <span className={line.ok ? 'text-success-text' : 'text-destructive-text'}>{line.text}</span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {error ? (
          <ErrorState compact title="环境信息加载失败" onRetry={onRetry} />
        ) : !loading && managerUrlMissing ? (
          <p className="text-xs text-muted-foreground">未配置对外地址，按当前访问地址显示</p>
        ) : null}
      </CardContent>
    </Card>
  );
}
