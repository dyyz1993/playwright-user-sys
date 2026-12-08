import { Copy, Eye, EyeOff, KeyRound, LoaderCircle, RotateCcw } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { ErrorState } from '@/components/shared/ErrorState';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { maskApiKey } from '@/lib/format';
import { FocusReturnConfirmDialog } from './FocusReturnConfirmDialog';

export type MyApiKeyCardProps = {
  /** null = 还没有 API Key */
  apiKey: string | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  /** 重置（没有 Key 时是生成）当前管理员自己的 Key；成功返回新 Key，失败抛出 ApiError */
  onRegenerate: () => Promise<string>;
  regenerating: boolean;
};

type RegenerateKind = 'reset' | 'generate';

/** 管理员自己的 API Key：掩码显示、显示 / 隐藏、复制、重置（带确认）、没有 Key 时生成 */
export function MyApiKeyCard({ apiKey, loading, error, onRetry, onRegenerate, regenerating }: MyApiKeyCardProps) {
  const [revealed, setRevealed] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const resetButtonRef = useRef<HTMLButtonElement | null>(null);

  const finishRegenerate = async (kind: RegenerateKind) => {
    try {
      await onRegenerate();
      // 卡片直接显示新的 Key（展开状态）
      setRevealed(true);
      toast.success(kind === 'reset' ? 'API Key 已重置，旧 Key 已失效' : 'API Key 已生成');
    } catch (cause) {
      toast.error(`${kind === 'reset' ? '重置' : '生成'}失败：${toApiError(undefined, cause).message}`, {
        duration: 6000,
      });
    } finally {
      setConfirmOpen(false);
    }
  };

  const handleCopy = async () => {
    if (!apiKey) return;
    try {
      await navigator.clipboard.writeText(apiKey);
      toast.success('已复制');
    } catch {
      toast.error('复制失败，请手动复制');
    }
  };

  return (
    <Card data-testid="playground-key-card" className="min-w-0 gap-4 py-5">
      <CardHeader>
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          <KeyRound aria-hidden className="h-4 w-4 text-muted-foreground" />
          我的 API Key
        </h2>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading ? (
          <Skeleton className="h-6 w-48" data-testid="playground-key-value" />
        ) : error ? (
          <ErrorState title="API Key 加载失败" onRetry={onRetry} />
        ) : apiKey === null ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground">还没有 API Key</span>
            <Button
              type="button"
              size="sm"
              data-testid="playground-key-generate"
              disabled={regenerating}
              onClick={() => void finishRegenerate('generate')}
            >
              {regenerating ? <LoaderCircle aria-hidden className="animate-spin" /> : <KeyRound aria-hidden />}
              {regenerating ? '生成中…' : '生成 API Key'}
            </Button>
          </div>
        ) : (
          <>
            {/* 真掩码：没点「显示」时 DOM 里没有完整 Key */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <code
                data-testid="playground-key-value"
                title={revealed ? apiKey : undefined}
                className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1.5 font-mono text-xs text-foreground"
              >
                {revealed ? apiKey : maskApiKey(apiKey)}
              </code>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="playground-key-toggle"
                  aria-label={revealed ? '隐藏 API Key' : '显示 API Key'}
                  onClick={() => setRevealed((prev) => !prev)}
                >
                  {revealed ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                  {revealed ? '隐藏' : '显示'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="playground-key-copy"
                  aria-label="复制 API Key"
                  onClick={() => void handleCopy()}
                >
                  <Copy aria-hidden />
                  复制
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  ref={resetButtonRef}
                  data-testid="playground-key-reset"
                  disabled={regenerating}
                  onClick={() => setConfirmOpen(true)}
                >
                  <RotateCcw aria-hidden />
                  重置
                </Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">重置后旧 Key 立即失效</p>
          </>
        )}
      </CardContent>

      <FocusReturnConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        getReturnFocus={() => resetButtonRef.current}
        title="重置 API Key？"
        description="重置后旧 Key 立即失效，所有还在用旧 Key 的程序都会请求失败。新 Key 会显示在这张卡片里。"
        confirmText={regenerating ? '重置中…' : '重置'}
        destructive
        loading={regenerating}
        testId="playground-key-reset-dialog"
        onConfirm={() => void finishRegenerate('reset')}
      />
    </Card>
  );
}
