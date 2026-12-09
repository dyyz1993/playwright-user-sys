import { LoaderCircle } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

export type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  onConfirm: () => void | Promise<void>;
  description?: string;
  children?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
  loading?: boolean;
  /** 只禁用确认按钮（例如表单还没填合法）：不转圈，取消和 Esc 照常可用 */
  confirmDisabled?: boolean;
  /**
   * 关闭后把焦点还给它，优先于默认的「打开确认框之前有焦点的那个元素」。
   * 关闭那一刻才取值：触发按钮可能已经不在页面上了（会话结束后面板里的「结束会话」），
   * 取到的元素还连在页面上才聚焦，否则退回默认规则。
   */
  getReturnFocus?: () => HTMLElement | null;
  testId?: string;
};

/** 此刻有焦点的元素；焦点在 body / html 上（没有元素有焦点）时是 null */
function focusedElement(): HTMLElement | null {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement) || element === document.body || element === document.documentElement) {
    return null;
  }
  return element;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  onConfirm,
  description,
  children,
  confirmText = '确认',
  cancelText = '取消',
  destructive = false,
  loading = false,
  confirmDisabled = false,
  getReturnFocus,
  testId = 'confirm-dialog',
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  /** 打开确认框之前有焦点的元素 */
  const returnTargetRef = useRef<HTMLElement | null>(null);
  const getReturnFocusRef = useRef(getReturnFocus);
  getReturnFocusRef.current = getReturnFocus;

  const confirmIsDisabled = loading || confirmDisabled;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (loading && !next) return;
        onOpenChange(next);
      }}
    >
      <AlertDialogContent
        data-testid={testId}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          // 此刻焦点还在打开前的元素上：记下来，关闭后还给它
          returnTargetRef.current = focusedElement();
          // 危险操作落「取消」；确认按钮此刻用不了（禁用中 / 加载中）也落「取消」，禁用的按钮聚焦不了
          const firstTarget = destructive || confirmIsDisabled ? cancelRef.current : confirmRef.current;
          if (firstTarget && !firstTarget.disabled) {
            firstTarget.focus({ preventScroll: true });
          } else if (event.currentTarget instanceof HTMLElement) {
            // 两个按钮都用不了（一打开就在提交中）：焦点落到对话框本身，不能留在遮罩后面
            event.currentTarget.focus({ preventScroll: true });
          }
        }}
        onEscapeKeyDown={(event) => {
          if (loading) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          // 底座的模态对话框关闭时只聚焦它自己的 Trigger，这里没有用 Trigger：不拦下的话焦点会丢到 body。
          // 走到这里时退出动画已经放完、确认框已经卸载，不会在动画期间抢焦点
          event.preventDefault();
          const preferred = getReturnFocusRef.current?.();
          const target = preferred?.isConnected ? preferred : returnTargetRef.current;
          returnTargetRef.current = null;
          if (target?.isConnected) target.focus({ preventScroll: true });
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description ? <AlertDialogDescription>{description}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter>
          <Button
            ref={cancelRef}
            type="button"
            variant="outline"
            disabled={loading}
            data-testid={`${testId}-cancel`}
            onClick={() => onOpenChange(false)}
          >
            {cancelText}
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            disabled={confirmIsDisabled}
            data-testid={`${testId}-confirm`}
            onClick={() => void onConfirm()}
          >
            {loading ? <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" /> : null}
            {confirmText}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
