import { CircleCheck, TriangleAlert } from 'lucide-react';
import { CopyButton } from '@/components/shared/CopyButton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export type QuickCreateUserResultProps = {
  userId: number;
  username: string;
  password: string;
  apiKey: string;
  onViewUser: (userId: number) => void;
  onClose: () => void;
};

/** 创建成功后的结果态：初始密码和 API Key 各完整显示这一次，各有复制按钮 */
export function QuickCreateUserResult({
  userId,
  username,
  password,
  apiKey,
  onViewUser,
  onClose,
}: QuickCreateUserResultProps) {
  return (
    <div data-testid="quick-create-result" className="space-y-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <CircleCheck aria-hidden className="h-5 w-5 shrink-0 text-success" />
          <span>{`用户「${username}」创建成功`}</span>
        </DialogTitle>
      </DialogHeader>

      <Alert className="border-warning/30 bg-warning/10 text-warning-text">
        <TriangleAlert aria-hidden className="h-4 w-4 text-warning-text" />
        <AlertDescription className="text-warning-text">
          请把初始密码和 API Key 转交给用户。初始密码关闭后无法再次查看；API Key
          之后可以在用户详情里点「显示」再次查看。
        </AlertDescription>
      </Alert>

      <div className="space-y-3">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-foreground">初始密码</span>
            <CopyButton value={password} label="复制初始密码" testId="quick-create-result-copy-password" />
          </div>
          <div className="rounded-md border bg-muted/50 px-3 py-2">
            <code
              data-testid="quick-create-result-password"
              className="block break-all font-mono text-xs text-foreground"
            >
              {password}
            </code>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-foreground">API Key</span>
            <CopyButton value={apiKey} label="复制 API Key" testId="quick-create-result-copy-key" />
          </div>
          <div className="rounded-md border bg-muted/50 px-3 py-2">
            <code data-testid="quick-create-result-key" className="block break-all font-mono text-xs text-foreground">
              {apiKey}
            </code>
          </div>
        </div>
      </div>

      <DialogFooter className="pt-2">
        <Button
          type="button"
          variant="outline"
          data-testid="quick-create-result-view-user"
          onClick={() => onViewUser(userId)}
        >
          查看用户
        </Button>
        <Button type="button" data-testid="quick-create-result-close" onClick={onClose}>
          关闭
        </Button>
      </DialogFooter>
    </div>
  );
}
