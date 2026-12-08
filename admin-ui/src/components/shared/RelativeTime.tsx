import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { useNow } from '@/lib/use-now';

export type RelativeTimeProps = {
  value: string;
  testId?: string;
};

export function RelativeTime({ value, testId }: RelativeTimeProps) {
  useNow(60_000);
  return (
    <time dateTime={value} title={formatDateTime(value)} data-testid={testId} className="whitespace-nowrap">
      {formatRelativeTime(value)}
    </time>
  );
}
