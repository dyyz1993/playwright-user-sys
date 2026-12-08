import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

export type CopyButtonProps = {
  value: string;
  label?: string;
  testId?: string;
};

export function CopyButton({ value, label, testId }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success('已复制');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('复制失败，请手动复制');
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size={label ? 'sm' : 'icon'}
      aria-label={label ?? '复制'}
      data-testid={testId}
      className={label ? 'h-7 px-2 text-xs' : 'h-7 w-7'}
      onClick={(event) => {
        event.stopPropagation();
        void handleCopy();
      }}
    >
      {copied ? (
        <Check aria-hidden className="h-3.5 w-3.5 text-success" />
      ) : (
        <Copy aria-hidden className="h-3.5 w-3.5" />
      )}
      {label ? <span>{label}</span> : null}
    </Button>
  );
}
