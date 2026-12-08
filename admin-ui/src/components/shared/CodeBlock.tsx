import { CopyButton } from './CopyButton';

export type CodeBlockProps = {
  code: string;
  language?: string;
  title?: string;
  testId?: string;
};

export function CodeBlock({ code, language, title, testId }: CodeBlockProps) {
  const headerText = title ?? language;
  return (
    <div data-testid={testId} className="overflow-hidden rounded-lg border bg-card">
      <div className="flex items-center justify-between border-b bg-muted/60 px-3 py-1.5">
        <span className="text-xs font-medium text-neutral-text">{headerText ?? '代码'}</span>
        <CopyButton value={code} />
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[13px] leading-5 text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}
