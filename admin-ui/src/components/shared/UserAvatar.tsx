import { cn } from '@/lib/utils';

export type UserAvatarProps = {
  username?: string | null;
  size?: 'sm' | 'md';
  testId?: string;
};

export function UserAvatar({ username, size = 'md', testId }: UserAvatarProps) {
  const initial = username?.trim().charAt(0).toUpperCase() || '?';
  return (
    <span
      data-testid={testId}
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full bg-primary/15 font-medium text-primary select-none',
        size === 'sm' ? 'h-6 w-6 text-xs' : 'h-8 w-8 text-sm'
      )}
    >
      {initial}
    </span>
  );
}
