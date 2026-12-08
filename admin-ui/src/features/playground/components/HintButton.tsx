import type { ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

type ButtonProps = ComponentProps<typeof Button>;

export type HintButtonProps = ButtonProps & {
  /** 按钮禁用时悬停显示的原因；需要 TooltipProvider */
  disabledHint?: string;
};

/**
 * 禁用时带悬停提示的按钮。
 * 禁用的按钮自己不响应鼠标事件，所以要显示提示时外面得包一层 span，由它触发 Tooltip。
 */
export function HintButton({ disabled, disabledHint, children, ...props }: HintButtonProps) {
  const showHint = Boolean(disabled) && Boolean(disabledHint);

  const button = (
    <Button type="button" disabled={disabled} title={showHint ? disabledHint : undefined} {...props}>
      {children}
    </Button>
  );

  if (!showHint) return button;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex" tabIndex={0}>
          {button}
        </span>
      </TooltipTrigger>
      <TooltipContent>{disabledHint}</TooltipContent>
    </Tooltip>
  );
}
