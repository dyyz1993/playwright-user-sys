import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

export type IconCopyButtonProps = {
  value: string;
  label: string;
  testId?: string;
};

/** 纯图标复制按钮（带 aria-label，不展示文本标签，用于表格行和抽屉的紧凑复制操作） */
export function IconCopyButton({ value, label, testId }: IconCopyButtonProps) {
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
      size="icon"
      aria-label={label}
      title={label}
      data-testid={testId}
      className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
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
    </Button>
  );
}
