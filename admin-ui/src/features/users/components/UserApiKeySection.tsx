import { Copy, Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useRevealUserApiKey } from '../api';
import { PLACEHOLDER_API_KEY_DOTS } from '../constants';
import { maskRevealedApiKey } from '../utils';

type KeyViewState =
  | { phase: 'unfetched' }
  | { phase: 'empty' }
  | { phase: 'shown'; value: string }
  | { phase: 'masked'; value: string };

export type UserApiKeySectionProps = {
  userId: number;
  /** 重置 Key 成功后由抽屉传入新 Key，直接进入已隐藏（前 4…后 4）状态 */
  resetKeyValue?: string | null;
};

export function UserApiKeySection({ userId, resetKeyValue }: UserApiKeySectionProps) {
  const revealMutation = useRevealUserApiKey();
  const [state, setState] = useState<KeyViewState>({ phase: 'unfetched' });

  useEffect(() => {
    setState({ phase: 'unfetched' });
  }, [userId]);

  useEffect(() => {
    if (resetKeyValue) {
      setState({ phase: 'masked', value: resetKeyValue });
    }
  }, [resetKeyValue]);

  const handleShow = async () => {
    if (state.phase === 'masked') {
      setState({ phase: 'shown', value: state.value });
      return;
    }
    try {
      const apiKey = await revealMutation.mutateAsync(userId);
      if (!apiKey) {
        setState({ phase: 'empty' });
        return;
      }
      setState({ phase: 'shown', value: apiKey });
    } catch (error) {
      const apiError = toApiError(undefined, error);
      toast.error(apiError.message || '读取 API Key 失败', { duration: 6000 });
    }
  };

  const handleCopy = async () => {
    if (state.phase !== 'shown' && state.phase !== 'masked') return;
    try {
      await navigator.clipboard.writeText(state.value);
      toast.success('已复制');
    } catch {
      toast.error('复制失败，请手动复制');
    }
  };

  const inputValue =
    state.phase === 'unfetched'
      ? PLACEHOLDER_API_KEY_DOTS
      : state.phase === 'empty'
        ? '该用户还没有 API Key'
        : state.phase === 'shown'
          ? state.value
          : maskRevealedApiKey(state.value);

  const hasValue = state.phase === 'shown' || state.phase === 'masked';

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-foreground">API Key</h3>
      <div className="flex items-center gap-2">
        <Input
          readOnly
          value={inputValue}
          data-testid="user-drawer-key"
          aria-label="API Key"
          className="h-9 flex-1 font-mono text-xs"
        />
        {state.phase === 'shown' ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="user-drawer-key-hide"
            aria-label="隐藏 API Key"
            onClick={() => setState({ phase: 'masked', value: state.value })}
          >
            <EyeOff aria-hidden className="h-3.5 w-3.5" />
            隐藏
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="user-drawer-key-show"
            aria-label="显示 API Key"
            disabled={revealMutation.isPending}
            onClick={() => void handleShow()}
          >
            {revealMutation.isPending ? (
              <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Eye aria-hidden className="h-3.5 w-3.5" />
            )}
            显示
          </Button>
        )}
        {hasValue ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="user-drawer-key-copy"
            aria-label="复制 API Key"
            onClick={() => void handleCopy()}
          >
            <Copy aria-hidden className="h-3.5 w-3.5" />
            复制
          </Button>
        ) : null}
      </div>
      {state.phase === 'unfetched' ? (
        <p className="text-xs text-muted-foreground">点击「显示」才会从服务器读取完整 Key</p>
      ) : null}
    </section>
  );
}
