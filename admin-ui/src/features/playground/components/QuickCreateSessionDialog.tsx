import { CircleAlert, LoaderCircle, MonitorPlay, X } from 'lucide-react';
import { type RefObject, useRef } from 'react';
import { UserSelect, type UserSelectProps } from '@/components/shared/UserSelect';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ignoreToastOutside } from '@/components/ui/toast-outside';
import type { SessionIdentity } from '../types';

export type QuickCreateSessionDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 当前选的身份：'me' = 管理员自己，数字 = 替这个 ID 的用户创建 */
  identity: SessionIdentity;
  onIdentityChange: (next: SessionIdentity) => void;
  /** 当前登录的管理员用户名：身份默认项是「我自己（{用户名}）」 */
  managerUserName: string | null;
  /** 管理员自己有没有 API Key：身份是「我自己」而又没有 Key 时不能创建 */
  hasApiKey: boolean;
  /** 身份是用户时正文里显示的用户名；还没取到时是 null（显示「用户 #ID」） */
  selectedUserName: string | null;
  /** 正在创建（取 Key、发请求期间）：「创建会话」加载并禁用，对话框关不掉 */
  isPending: boolean;
  /** 点「创建会话」：取 Key、发请求都由页面做，对话框自己不发请求 */
  onConfirm: () => void;
  /** 身份选择器的候选与回显（本域 api.ts 的 searchUsers / lookupUser） */
  onSearch: UserSelectProps['onSearch'];
  onLookup: UserSelectProps['onLookup'];
  /** 对话框关闭后把焦点还给它（「快速创建会话」按钮） */
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
  /** 页面把它置成 true 时，这一次关闭不回焦（焦点要落到响应查看器） */
  skipReturnFocusRef?: RefObject<boolean>;
};

const CLOSE_BUTTON_CLASS =
  'absolute top-4 right-4 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-opacity hover:opacity-100 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50';

/**
 * 快速创建会话：选身份 → 创建。正文随身份变；自己没有 Key 时不能以自己的身份创建，
 * 但仍可以替别的用户创建（候选由页面注入）。它自己不发请求。
 */
export function QuickCreateSessionDialog({
  open,
  onOpenChange,
  identity,
  onIdentityChange,
  managerUserName,
  hasApiKey,
  selectedUserName,
  isPending,
  onConfirm,
  onSearch,
  onLookup,
  returnFocusRef,
  skipReturnFocusRef,
}: QuickCreateSessionDialogProps) {
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const isMe = identity === 'me';
  const canConfirm = isMe ? hasApiKey : true;
  const meLabel = managerUserName ? `我自己（${managerUserName}）` : '我自己';
  const userName = selectedUserName ?? (isMe ? null : `#${identity}`);

  const requestClose = () => {
    if (isPending) return;
    onOpenChange(false);
  };

  const handleOpenChange = (next: boolean) => {
    if (next) {
      onOpenChange(true);
      return;
    }
    requestClose();
  };

  const firstLine = isMe
    ? '将用你的 API Key 创建一个浏览器会话，默认请求体是 { }。'
    : `将用用户「${userName}」的 API Key 创建一个浏览器会话，积分从 ${userName} 扣，默认请求体是 { }。`;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        ref={contentRef}
        data-testid="playground-quick-session-dialog"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          // 普通对话框：焦点落主按钮；主按钮禁用时落到对话框本身
          event.preventDefault();
          const target = confirmRef.current && !confirmRef.current.disabled ? confirmRef.current : contentRef.current;
          target?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (skipReturnFocusRef?.current) {
            skipReturnFocusRef.current = false;
            event.preventDefault();
            return;
          }
          if (returnFocusRef?.current) {
            event.preventDefault();
            returnFocusRef.current.focus();
          }
        }}
        onPointerDownOutside={(event) => {
          ignoreToastOutside(event);
          if (isPending) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (isPending) event.preventDefault();
        }}
      >
        <button
          type="button"
          aria-label="关闭"
          disabled={isPending}
          onClick={requestClose}
          className={CLOSE_BUTTON_CLASS}
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
        <DialogHeader>
          <DialogTitle>创建一个浏览器会话？</DialogTitle>
          <DialogDescription className="sr-only">选择以谁的身份创建；创建会话会消耗积分</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div role="group" aria-labelledby="playground-quick-session-identity-label" className="space-y-1.5">
            <p id="playground-quick-session-identity-label" className="text-sm font-medium text-foreground">
              以谁的身份创建
            </p>
            <UserSelect
              value={isMe ? null : identity}
              onChange={(id) => onIdentityChange(id ?? 'me')}
              placeholder={meLabel}
              disabled={isPending}
              testId="playground-quick-session-identity"
              onSearch={onSearch}
              onLookup={onLookup}
            />
          </div>

          <div className="space-y-1 text-sm">
            <p className="text-foreground">{firstLine}</p>
            <p className="text-muted-foreground">创建会话会消耗积分，直到会话结束。</p>
            <p className="text-muted-foreground">没有可用机器或积分不足时，接口会返回错误。</p>
            {!canConfirm ? (
              <p role="alert" className="flex items-center gap-1.5 text-destructive-text">
                <CircleAlert aria-hidden className="h-4 w-4 shrink-0" />
                请先生成 API Key
              </p>
            ) : null}
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            data-testid="playground-quick-session-cancel"
            disabled={isPending}
            onClick={requestClose}
          >
            取消
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            data-testid="playground-quick-session-confirm"
            disabled={isPending || !canConfirm}
            onClick={onConfirm}
          >
            {isPending ? <LoaderCircle aria-hidden className="animate-spin" /> : <MonitorPlay aria-hidden />}
            {isPending ? '创建中…' : '创建会话'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
