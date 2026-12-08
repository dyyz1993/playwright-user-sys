import { CircleCheck, Copy, TriangleAlert } from 'lucide-react';
import { useRef } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export type ApiKeyRevealDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiKey: string;
  username: string;
  userId: number;
  onViewUser?: (userId: number) => void;
};

export function ApiKeyRevealDialog({
  open,
  onOpenChange,
  apiKey,
  username,
  userId,
  onViewUser,
}: ApiKeyRevealDialogProps) {
  const copyButtonRef = useRef<HTMLButtonElement>(null);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(apiKey);
      toast.success('已复制');
    } catch {
      toast.error('复制失败，请手动复制');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="api-key-reveal-dialog"
        className="sm:max-w-[520px]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          copyButtonRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CircleCheck aria-hidden className="h-5 w-5 text-success" />
            API Key 已重置
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <Alert className="border-warning/30 bg-warning/10 text-warning-text">
            <TriangleAlert aria-hidden className="h-4 w-4" />
            <AlertDescription className="text-warning-text">
              请现在复制并妥善保存。关闭后可以在用户详情里点「显示」再次查看。
            </AlertDescription>
          </Alert>

          <div className="flex items-center gap-6 text-sm">
            <span className="text-muted-foreground">用户</span>
            <span className="font-medium text-foreground">{username}</span>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">API Key</span>
              <Button
                ref={copyButtonRef}
                type="button"
                variant="outline"
                size="sm"
                data-testid="api-key-reveal-copy-key"
                onClick={() => void handleCopy()}
              >
                <Copy aria-hidden className="h-3.5 w-3.5" />
                复制 API Key
              </Button>
            </div>
            <div className="rounded-md border bg-muted/40 px-3 py-2.5">
              <code
                data-testid="api-key-reveal-key"
                className="block break-all font-mono text-xs leading-relaxed text-foreground select-all"
              >
                {apiKey}
              </code>
            </div>
          </div>
        </div>

        <DialogFooter className="gap-2">
          {onViewUser ? (
            <Button
              type="button"
              variant="outline"
              data-testid="api-key-reveal-view-user"
              onClick={() => {
                onOpenChange(false);
                onViewUser(userId);
              }}
            >
              查看用户
            </Button>
          ) : null}
          <Button type="button" data-testid="api-key-reveal-close" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
