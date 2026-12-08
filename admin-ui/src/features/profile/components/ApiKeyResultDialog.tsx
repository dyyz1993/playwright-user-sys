import { CircleCheck } from 'lucide-react';
import { CopyButton } from '@/components/shared/CopyButton';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type ApiKeyResultDialogProps = {
  open: boolean;
  apiKey: string | null;
  onClose: () => void;
};

export function ApiKeyResultDialog({ open, apiKey, onClose }: ApiKeyResultDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent data-testid="profile-key-result" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CircleCheck aria-hidden className="h-5 w-5 text-success" />
            新的 API Key
          </DialogTitle>
          <DialogDescription>请复制保存。之后可以在本页点「显示」再次查看。</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2">
          <code
            data-testid="profile-key-result-value"
            className="min-w-0 flex-1 break-all font-mono text-xs text-foreground"
          >
            {apiKey ?? ''}
          </code>
          {apiKey ? <CopyButton value={apiKey} label="复制" testId="profile-key-result-copy" /> : null}
        </div>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
