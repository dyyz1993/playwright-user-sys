import { Cable, CircleAlert, Code, Network, Plug, RotateCw, Server } from 'lucide-react';
import { useState } from 'react';
import { CopyButton } from '@/components/shared/CopyButton';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import { absoluteUrl } from '@/lib/utils';
import { buildManagerBaseUrl, buildQuickStartSnippets, buildWsUrl } from '../utils';

type ConnectionCardProps = {
  managerUrl: string | null | undefined;
  grpcPort: number | undefined;
  proxyPort: number | undefined;
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
};

type QuickStartTab = 'node' | 'python' | 'curl';

export function ConnectionCard({ managerUrl, grpcPort, proxyPort, isPending, isError, onRetry }: ConnectionCardProps) {
  const [tab, setTab] = useState<QuickStartTab>('node');
  const showSkeleton = useDelayedPending(isPending);

  const origin = absoluteUrl('');
  const baseUrl = buildManagerBaseUrl(managerUrl ?? null, origin);
  const wsUrl = buildWsUrl(managerUrl ?? null, origin);
  const snippets = buildQuickStartSnippets(baseUrl);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">连接信息</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {isError ? (
          <div
            data-testid="profile-connection-error"
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
          >
            <div className="flex min-w-0 items-center gap-2 text-destructive-text">
              <CircleAlert aria-hidden className="h-4 w-4 shrink-0" />
              <span>连接信息加载失败</span>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={onRetry} data-testid="profile-connection-retry">
              <RotateCw aria-hidden className="h-3.5 w-3.5" />
              重试
            </Button>
          </div>
        ) : showSkeleton ? (
          <div className="space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <>
            <div className="space-y-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Cable aria-hidden className="h-3.5 w-3.5" />
                    <span>WS 连接地址</span>
                  </div>
                  <p data-testid="profile-ws-url" className="break-all font-mono text-xs text-foreground">
                    {wsUrl}
                  </p>
                </div>
                <CopyButton value={wsUrl} testId="profile-ws-copy" />
              </div>

              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Server aria-hidden className="h-3.5 w-3.5" />
                    <span>管理端地址</span>
                  </div>
                  <p data-testid="profile-base-url" className="break-all font-mono text-xs text-foreground">
                    {baseUrl}
                  </p>
                </div>
                <CopyButton value={baseUrl} testId="profile-base-copy" />
              </div>

              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Plug aria-hidden className="h-3.5 w-3.5" />
                  gRPC 端口
                </span>
                <span data-testid="profile-grpc-port" className="font-mono text-xs font-medium tabular-nums">
                  {grpcPort ?? '—'}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Network aria-hidden className="h-3.5 w-3.5" />
                  代理端口
                </span>
                <span data-testid="profile-proxy-port" className="font-mono text-xs font-medium tabular-nums">
                  {proxyPort ?? '—'}
                </span>
              </div>
            </div>

            <div data-testid="profile-quick-start" className="space-y-2 border-t pt-3">
              <div className="flex items-center gap-1.5 text-sm font-medium">
                <Code aria-hidden className="h-4 w-4 text-muted-foreground" />
                <span>快速开始</span>
              </div>
              <Tabs value={tab} onValueChange={(v) => setTab(v as QuickStartTab)}>
                <TabsList className="grid w-full grid-cols-3">
                  <TabsTrigger value="node" data-testid="profile-quick-start-tab-node">
                    Node.js
                  </TabsTrigger>
                  <TabsTrigger value="python" data-testid="profile-quick-start-tab-python">
                    Python
                  </TabsTrigger>
                  <TabsTrigger value="curl" data-testid="profile-quick-start-tab-curl">
                    cURL
                  </TabsTrigger>
                </TabsList>

                <TabsContent value={tab} className="mt-2">
                  <div data-testid={`profile-quick-start-${tab}`} className="overflow-hidden rounded-lg border bg-card">
                    <div className="flex items-center justify-between border-b bg-muted/60 px-3 py-1.5">
                      <span className="text-xs font-medium text-neutral-text">
                        {tab === 'node' ? 'Node.js' : tab === 'python' ? 'Python' : 'cURL'}
                      </span>
                      <CopyButton value={snippets[tab]} testId="profile-quick-start-copy" />
                    </div>
                    <pre tabIndex={0} className="overflow-x-auto p-3 font-mono text-xs leading-5 text-foreground">
                      <code>{snippets[tab]}</code>
                    </pre>
                  </div>
                </TabsContent>
              </Tabs>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
