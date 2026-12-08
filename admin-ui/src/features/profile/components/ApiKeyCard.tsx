import { Eye, EyeOff, LoaderCircle, RotateCcw, Zap } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ApiError } from '@/api/errors';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { CopyButton } from '@/components/shared/CopyButton';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useDelayedPending } from '@/lib/use-delayed-pending';
import { useRegenerateApiKey, useRevealMyApiKey, useTestConnection } from '../api';
import { maskProfileApiKey } from '../utils';
import { ApiKeyResultDialog } from './ApiKeyResultDialog';

type ApiKeyCardProps = {
  userLoading: boolean;
};

type KeyStatus = 'unfetched' | 'ready' | 'none';

const UNFETCHED_DOTS = '••••••••••••••••';

export function ApiKeyCard({ userLoading }: ApiKeyCardProps) {
  const [keyStatus, setKeyStatus] = useState<KeyStatus>('unfetched');
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [hasRevealedUI, setHasRevealedUI] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resultKey, setResultKey] = useState<string | null>(null);

  const revealMutation = useRevealMyApiKey();
  const regenerateMutation = useRegenerateApiKey();
  const testConnectionMutation = useTestConnection();
  const showSkeleton = useDelayedPending(userLoading);

  const isTesting = testConnectionMutation.isPending || (revealMutation.isPending && !hasRevealedUI);

  const fetchKeyOnce = async (): Promise<string | null> => {
    if (keyStatus === 'ready') return apiKey;
    if (keyStatus === 'none') return null;
    const fetched = await revealMutation.mutateAsync();
    if (fetched === null) {
      setKeyStatus('none');
      setApiKey(null);
      return null;
    }
    setKeyStatus('ready');
    setApiKey(fetched);
    return fetched;
  };

  const handleToggleReveal = async () => {
    if (keyStatus === 'ready') {
      if (!hasRevealedUI) {
        setHasRevealedUI(true);
        setRevealed(true);
      } else {
        setRevealed((prev) => !prev);
      }
      return;
    }
    try {
      const fetched = await fetchKeyOnce();
      if (fetched !== null) {
        setHasRevealedUI(true);
        setRevealed(true);
      }
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : '读取 API Key 失败';
      toast.error(message);
    }
  };

  const runRegenerate = async () => {
    try {
      const nextKey = await regenerateMutation.mutateAsync();
      setConfirmOpen(false);
      setKeyStatus('ready');
      setApiKey(nextKey);
      setHasRevealedUI(true);
      setRevealed(false);
      setResultKey(nextKey);
    } catch (error) {
      setConfirmOpen(false);
      if (error instanceof ApiError && error.status === 429) {
        toast.error('操作过于频繁，请稍后再试');
      } else {
        const message = error instanceof Error && error.message ? error.message : '重置 API Key 失败';
        toast.error(message);
      }
    }
  };

  const handleResetClick = () => {
    if (keyStatus === 'none') {
      void runRegenerate();
      return;
    }
    setConfirmOpen(true);
  };

  const handleTestConnection = async () => {
    let keyToUse = apiKey;
    if (keyStatus === 'unfetched') {
      try {
        keyToUse = await fetchKeyOnce();
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : '读取 API Key 失败';
        toast.error(message);
        return;
      }
    }
    if (!keyToUse) {
      toast.error('请先生成 API Key');
      return;
    }
    try {
      await testConnectionMutation.mutateAsync(keyToUse);
      toast.success('连接成功，API Key 有效');
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : '连接测试失败';
      toast.error(message);
    }
  };

  const displayText =
    !hasRevealedUI || apiKey === null ? UNFETCHED_DOTS : revealed ? apiKey : maskProfileApiKey(apiKey);

  const testButton = (
    <Button
      type="button"
      variant="outline"
      className="w-full sm:flex-1"
      disabled={keyStatus === 'none' || isTesting || regenerateMutation.isPending}
      data-testid="profile-test-connection"
      onClick={() => void handleTestConnection()}
    >
      {isTesting ? (
        <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
      ) : (
        <Zap aria-hidden className="h-4 w-4" />
      )}
      {isTesting ? '测试中…' : '测试连接'}
    </Button>
  );

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">API Key</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {showSkeleton ? (
          <div className="space-y-3">
            <Skeleton className="h-9 w-full" />
            <div className="flex flex-col gap-2 sm:flex-row">
              <Skeleton className="h-9 flex-1" />
              <Skeleton className="h-9 flex-1" />
            </div>
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">您的 API Key</p>
              {keyStatus === 'none' ? (
                <div className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
                  尚未生成 API Key
                </div>
              ) : (
                <div className="flex items-center gap-1 rounded-md border bg-muted/40 px-2.5 py-1.5">
                  <code data-testid="profile-key" className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                    {displayText}
                  </code>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 shrink-0"
                    disabled={revealMutation.isPending}
                    aria-label={hasRevealedUI && revealed ? '隐藏 API Key' : '显示 API Key'}
                    data-testid="profile-key-toggle"
                    onClick={() => void handleToggleReveal()}
                  >
                    {revealMutation.isPending ? (
                      <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />
                    ) : hasRevealedUI && revealed ? (
                      <EyeOff aria-hidden className="h-3.5 w-3.5" />
                    ) : (
                      <Eye aria-hidden className="h-3.5 w-3.5" />
                    )}
                  </Button>
                  {hasRevealedUI && apiKey ? (
                    <CopyButton value={apiKey} label={undefined} testId="profile-key-copy" />
                  ) : null}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              {keyStatus === 'none' ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="w-full sm:flex-1">{testButton}</span>
                  </TooltipTrigger>
                  <TooltipContent>请先生成 API Key</TooltipContent>
                </Tooltip>
              ) : (
                testButton
              )}

              <Button
                type="button"
                variant={keyStatus === 'none' ? 'default' : 'destructive'}
                className="w-full sm:flex-1"
                disabled={regenerateMutation.isPending}
                data-testid="profile-key-reset"
                onClick={handleResetClick}
              >
                {regenerateMutation.isPending ? (
                  <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                ) : (
                  <RotateCcw aria-hidden className="h-4 w-4" />
                )}
                {keyStatus === 'none' ? '生成 API Key' : '重置 API Key'}
              </Button>
            </div>
          </>
        )}

        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="重置 API Key？"
          description="重置后旧 Key 立即失效，使用旧 Key 的程序将无法连接。此操作不可撤销。"
          cancelText="取消"
          confirmText="重置"
          destructive
          loading={regenerateMutation.isPending}
          testId="profile-key-confirm"
          onConfirm={runRegenerate}
        />

        <ApiKeyResultDialog open={resultKey !== null} apiKey={resultKey} onClose={() => setResultKey(null)} />
      </CardContent>
    </Card>
  );
}
