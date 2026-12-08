import { Eye, EyeOff, LoaderCircle, RefreshCw } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ignoreToastOutside } from '@/components/ui/toast-outside';
import { generateRandomPassword } from '@/lib/password';
import { CopyButton } from './CopyButton';

export type QuickCreateUserPayload = {
  username: string;
  password: string;
  role: 'admin' | 'user';
  email?: string;
  credits?: number;
};

export type QuickCreateUserDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: QuickCreateUserPayload) => Promise<{ id: number; api_key: string }>;
  onCreated?: (user: { id: number; api_key: string }) => void;
};

export function QuickCreateUserDialog({ open, onOpenChange, onSubmit, onCreated }: QuickCreateUserDialogProps) {
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(() => generateRandomPassword());
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<'admin' | 'user'>('user');
  const [credits, setCredits] = useState('0');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: number; api_key: string; password: string } | null>(null);

  const resetForm = () => {
    setUsername('');
    setEmail('');
    setPassword(generateRandomPassword());
    setShowPassword(false);
    setRole('user');
    setCredits('0');
    setError(null);
    setCreated(null);
  };

  const handleClose = (next: boolean) => {
    if (submitting && !next) return;
    if (!next) resetForm();
    onOpenChange(next);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = username.trim();
    if (!trimmed) {
      setError('请输入用户名');
      return;
    }
    if (password.length < 8) {
      setError('密码长度至少 8 位');
      return;
    }
    const parsedCredits = Number.parseInt(credits, 10);
    setSubmitting(true);
    setError(null);
    try {
      const result = await onSubmit({
        username: trimmed,
        password,
        role,
        email: email.trim() || undefined,
        credits: Number.isFinite(parsedCredits) && parsedCredits >= 0 ? parsedCredits : 0,
      });
      setCreated({ ...result, password });
      toast.success('用户已创建');
    } catch (err) {
      const apiErr = toApiError(undefined, err);
      setError(apiErr.message);
      toast.error(apiErr.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent
        data-testid="quick-create-user-dialog"
        onPointerDownOutside={ignoreToastOutside}
        className="sm:max-w-md"
      >
        {created ? (
          <div data-testid="quick-create-result" className="space-y-4">
            <DialogHeader>
              <DialogTitle>用户创建成功</DialogTitle>
              <DialogDescription>请立即保存密码和 API Key，关闭后将不再完整展示。</DialogDescription>
            </DialogHeader>
            <div className="space-y-3 rounded-md border bg-muted/40 p-3 text-sm">
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">初始密码</span>
                <div className="flex items-center justify-between gap-2">
                  <code data-testid="quick-create-result-password" className="truncate font-mono text-xs">
                    {created.password}
                  </code>
                  <CopyButton value={created.password} label="复制密码" testId="quick-create-result-copy-password" />
                </div>
              </div>
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">API Key</span>
                <div className="flex items-center justify-between gap-2">
                  <code data-testid="quick-create-result-key" className="truncate font-mono text-xs">
                    {created.api_key}
                  </code>
                  <CopyButton value={created.api_key} label="复制 Key" testId="quick-create-result-copy-key" />
                </div>
              </div>
            </div>
            <DialogFooter>
              {onCreated ? (
                <Button
                  type="button"
                  variant="outline"
                  data-testid="quick-create-result-view-user"
                  onClick={() => {
                    const user = { id: created.id, api_key: created.api_key };
                    handleClose(false);
                    onCreated(user);
                  }}
                >
                  查看用户
                </Button>
              ) : null}
              <Button type="button" data-testid="quick-create-result-close" onClick={() => handleClose(false)}>
                完成
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
            <DialogHeader>
              <DialogTitle>新建用户</DialogTitle>
              <DialogDescription>创建新账号并生成初始密码与 API Key。</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="qcu-username">用户名</Label>
                <Input
                  id="qcu-username"
                  data-testid="quick-create-username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="请输入用户名"
                  disabled={submitting}
                  autoFocus
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="qcu-email">邮箱（选填）</Label>
                <Input
                  id="qcu-email"
                  type="email"
                  data-testid="quick-create-email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="user@example.com"
                  disabled={submitting}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="qcu-password">初始密码</Label>
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Input
                      id="qcu-password"
                      type={showPassword ? 'text' : 'password'}
                      data-testid="quick-create-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={submitting}
                      className="pr-9 font-mono"
                    />
                    <button
                      type="button"
                      data-testid="quick-create-password-toggle"
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      {showPassword ? (
                        <EyeOff aria-hidden className="h-4 w-4" />
                      ) : (
                        <Eye aria-hidden className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="quick-create-regenerate"
                    disabled={submitting}
                    onClick={() => setPassword(generateRandomPassword())}
                  >
                    <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                    换一个
                  </Button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>角色</Label>
                  <Select value={role} onValueChange={(v) => setRole(v as 'admin' | 'user')} disabled={submitting}>
                    <SelectTrigger data-testid="quick-create-role">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="user">普通用户</SelectItem>
                      <SelectItem value="admin">管理员</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="qcu-credits">初始积分</Label>
                  <Input
                    id="qcu-credits"
                    type="number"
                    min={0}
                    data-testid="quick-create-credits"
                    value={credits}
                    onChange={(e) => setCredits(e.target.value)}
                    disabled={submitting}
                  />
                </div>
              </div>
              {error ? (
                <p role="alert" className="text-sm text-destructive-text">
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                data-testid="quick-create-cancel"
                disabled={submitting}
                onClick={() => handleClose(false)}
              >
                取消
              </Button>
              <Button type="submit" data-testid="quick-create-submit" disabled={submitting}>
                {submitting ? <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" /> : null}
                创建
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
