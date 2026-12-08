import { ConfirmDialog } from '@/components/shared/ConfirmDialog';

export type DiscardChangesDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
};

/**
 * 表单对话框的「放弃未保存的修改？」确认框：按危险操作处理（打开后焦点在「继续编辑」上，「放弃」是红色按钮）。
 * 锚点固定为 discard-dialog，两个快捷对话框共用。
 */
export function DiscardChangesDialog({ open, onOpenChange, onConfirm }: DiscardChangesDialogProps) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="放弃未保存的修改？"
      description="关闭后已填写的内容不会保存。"
      cancelText="继续编辑"
      confirmText="放弃"
      destructive
      onConfirm={onConfirm}
      testId="discard-dialog"
    />
  );
}
