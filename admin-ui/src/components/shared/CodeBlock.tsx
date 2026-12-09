import { CopyButton } from './CopyButton';

export type CodeBlockProps = {
  code: string;
  language?: string;
  title?: string;
  /** 里面那个复制按钮的锚点（默认没有） */
  copyTestId?: string;
  testId?: string;
};

export function CodeBlock({ code, language, title, copyTestId, testId }: CodeBlockProps) {
  const headerText = title ?? language;
  return (
    <div data-testid={testId} className="overflow-hidden rounded-lg border bg-card">
      <div className="flex items-center justify-between border-b bg-muted/60 px-3 py-1.5">
        <span className="text-xs font-medium text-neutral-text">{headerText ?? '代码'}</span>
        <CopyButton value={code} testId={copyTestId} />
      </div>
      {/* 能横向滚动的区域要能被键盘聚焦，才可以用方向键滚到被截掉的右边。
          焦点环画在内侧：外层容器是 overflow-hidden，画在外面会被裁掉 */}
      <pre
        tabIndex={0}
        className="overflow-x-auto p-3 font-mono text-[13px] leading-5 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}
