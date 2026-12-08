import { CopyButton, type CopyButtonProps } from '@/components/shared/CopyButton';
import { cn } from '@/lib/utils';

export type IconCopyButtonProps = CopyButtonProps & {
  className?: string;
};

/**
 * 纯图标的复制按钮：可读名称靠 CopyButton 里那段只给读屏软件的文字。
 * 外面必须包一层定位元素。sr-only 是绝对定位，不加 relative 时它的包含块是页面根，
 * 不受页面滚动容器（main）的裁剪，内容一长就会把整篇文档撑高——滚到底后整个外壳会被继续顶上去。
 */
export function IconCopyButton({ className, ...props }: IconCopyButtonProps) {
  return (
    <span className={cn('relative inline-flex shrink-0 [&_span]:sr-only', className)}>
      <CopyButton {...props} />
    </span>
  );
}
