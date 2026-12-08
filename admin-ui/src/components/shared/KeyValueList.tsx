import type { ReactNode } from 'react';

export type KeyValueItem = {
  label: string;
  value: ReactNode;
};

export type KeyValueListProps = {
  items: KeyValueItem[];
  testId?: string;
};

export function KeyValueList({ items, testId }: KeyValueListProps) {
  return (
    <dl data-testid={testId} className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
      {items.map((item) => (
        <div key={item.label} className="min-w-0 space-y-0.5">
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className="min-w-0 break-words text-sm text-foreground">{item.value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
