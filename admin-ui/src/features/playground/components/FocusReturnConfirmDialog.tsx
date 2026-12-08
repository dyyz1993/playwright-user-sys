import { useEffect, useRef } from 'react';
import { ConfirmDialog, type ConfirmDialogProps } from '@/components/shared/ConfirmDialog';

export type FocusReturnConfirmDialogProps = ConfirmDialogProps & {
  /**
   * 确认框关闭后把焦点还给它。关闭那一刻才取值：
   * 比如「结束会话」按钮在会话结束后已经不在了，这时退到面板本身。
   */
  getReturnFocus: () => HTMLElement | null;
};

/**
 * 共享 ConfirmDialog + 关闭后回焦。
 * Radix 的模态对话框关闭时只认 DialogTrigger，不用它就不还焦点（共享组件也没有回焦的入口），
 * 所以在这里补上：取消、Esc、确认之后，焦点都回到打开确认框之前操作的那个控件。
 */
export function FocusReturnConfirmDialog({ getReturnFocus, ...props }: FocusReturnConfirmDialogProps) {
  const wasOpenRef = useRef(false);
  const getReturnFocusRef = useRef(getReturnFocus);
  getReturnFocusRef.current = getReturnFocus;

  useEffect(() => {
    if (props.open) {
      wasOpenRef.current = true;
      return;
    }
    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;
    // 等这一拍提交完再移：确认框的退出动画期间它还在页面上，不能抢
    const timer = window.setTimeout(() => {
      const target = getReturnFocusRef.current();
      if (target?.isConnected) target.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [props.open]);

  return <ConfirmDialog {...props} />;
}
