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
  testId?: string;
};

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
  testId = 'confirm-dialog',
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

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
          if (destructive) {
            cancelRef.current?.focus();
          } else {
            confirmRef.current?.focus();
          }
        }}
        onEscapeKeyDown={(event) => {
          if (loading) event.preventDefault();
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
            disabled={loading}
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
