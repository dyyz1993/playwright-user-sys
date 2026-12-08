import { Braces } from 'lucide-react';
import { CodeBlock } from '@/components/shared/CodeBlock';
import { formatJson } from '@/lib/format';
import { maskSessionOptions } from '../utils';

export type SessionOptionsPanelProps = {
  options: unknown;
};

export function SessionOptionsPanel({ options }: SessionOptionsPanelProps) {
  const masked = maskSessionOptions(options);

  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Braces aria-hidden className="h-4 w-4 text-muted-foreground" />
        浏览器选项
      </h3>
      {masked === null ? (
        <p className="text-sm text-muted-foreground">无浏览器选项</p>
      ) : (
        <CodeBlock code={formatJson(masked)} language="json" title="浏览器选项" testId="session-options" />
      )}
    </section>
  );
}
