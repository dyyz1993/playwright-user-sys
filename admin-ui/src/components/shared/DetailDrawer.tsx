import type { ReactNode } from 'react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ignoreToastOutside } from '@/components/ui/toast-outside';
import { cn } from '@/lib/utils';

export type DetailDrawerProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  side?: 'left' | 'right';
  wide?: boolean;
  children: ReactNode;
  testId?: string;
};

export function DetailDrawer({
  open,
  onClose,
  title,
  description,
  side = 'right',
  wide = false,
  children,
  testId,
}: DetailDrawerProps) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <SheetContent
        side={side}
        data-testid={testId}
        onPointerDownOutside={ignoreToastOutside}
        className={cn(
          'flex h-dvh w-full max-w-none flex-col p-0',
          wide ? 'md:w-[640px] md:max-w-[640px]' : 'md:w-[480px] md:max-w-[480px]'
        )}
      >
        <SheetHeader className="border-b px-4 py-4 md:px-6 md:py-5">
          <SheetTitle className="pr-8">{title}</SheetTitle>
          {description ? <SheetDescription>{description}</SheetDescription> : null}
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4 py-4 md:px-6 md:py-5">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
