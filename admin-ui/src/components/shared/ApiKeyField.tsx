import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { maskApiKey } from '@/lib/format';
import { CopyButton } from './CopyButton';

export type ApiKeyFieldProps = {
  value: string | null;
  onReveal?: () => void;
  mask?: boolean;
  testId?: string;
};

export function ApiKeyField({ value, onReveal, mask = true, testId }: ApiKeyFieldProps) {
  const [revealed, setRevealed] = useState(!mask);

  const handleToggle = () => {
    if (value === null) {
      onReveal?.();
      return;
    }
    setRevealed((prev) => !prev);
  };

  const displayText = value === null ? '••••••••••••' : revealed ? value : maskApiKey(value);

  return (
    <div data-testid={testId} className="inline-flex max-w-full items-center gap-1.5">
      <code className="truncate rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">{displayText}</code>
      {mask || value === null ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          aria-label={revealed && value !== null ? '隐藏 API Key' : '显示 API Key'}
          onClick={handleToggle}
        >
          {revealed && value !== null ? (
            <EyeOff aria-hidden className="h-3.5 w-3.5" />
          ) : (
            <Eye aria-hidden className="h-3.5 w-3.5" />
          )}
        </Button>
      ) : null}
      {value !== null ? <CopyButton value={value} /> : null}
    </div>
  );
}
