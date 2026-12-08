import { ChevronsUpDown, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { UserAvatar } from './UserAvatar';

export type UserOption = {
  id: number;
  username: string;
  credits: number;
  disabledReason?: string;
};

export type UserSelectProps = {
  value: number | null;
  onChange: (id: number | null) => void;
  placeholder?: string;
  disabled?: boolean;
  testId?: string;
  onSearch: (keyword: string, signal: AbortSignal) => Promise<UserOption[]>;
  onLookup: (id: number, signal: AbortSignal) => Promise<UserOption | null>;
};

export function UserSelect({
  value,
  onChange,
  placeholder = '搜索并选择用户…',
  disabled = false,
  testId = 'user-select',
  onSearch,
  onLookup,
}: UserSelectProps) {
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [options, setOptions] = useState<UserOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [cache, setCache] = useState<Record<number, UserOption>>({});
  const onSearchRef = useRef(onSearch);
  const onLookupRef = useRef(onLookup);
  onSearchRef.current = onSearch;
  onLookupRef.current = onLookup;

  const selected = value !== null ? cache[value] : undefined;

  useEffect(() => {
    if (value === null || cache[value]) return;
    const controller = new AbortController();
    void onLookupRef
      .current(value, controller.signal)
      .then((found) => {
        if (found) setCache((prev) => ({ ...prev, [found.id]: found }));
      })
      .catch(() => {
        // ignore abort or lookup failure
      });
    return () => controller.abort();
  }, [value, cache]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      void onSearchRef
        .current(keyword.trim(), controller.signal)
        .then((items) => {
          setOptions(items.slice(0, 20));
          setCache((prev) => {
            const next = { ...prev };
            for (const item of items) next[item.id] = item;
            return next;
          });
        })
        .catch(() => {
          // ignore abort
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, keyword]);

  const handleSelect = (item: UserOption) => {
    if (item.disabledReason) return;
    setCache((prev) => ({ ...prev, [item.id]: item }));
    onChange(item.id);
    setOpen(false);
  };

  return (
    <div data-testid={testId} className="relative w-full">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-label={
              selected
                ? `选择用户：${selected.username}`
                : value !== null
                  ? `选择用户：用户 #${value}`
                  : `选择用户：${placeholder}`
            }
            aria-expanded={open}
            disabled={disabled}
            className="h-9 w-full justify-between px-3 font-normal"
          >
            {selected ? (
              <span className="flex min-w-0 items-center gap-2">
                <UserAvatar username={selected.username} size="sm" />
                <span className="truncate">{selected.username}</span>
              </span>
            ) : value !== null ? (
              <span className="truncate text-muted-foreground">用户 #{value}</span>
            ) : (
              <span className="truncate text-muted-foreground">{placeholder}</span>
            )}
            <span className="ml-2 flex shrink-0 items-center gap-1">
              {value !== null && !disabled ? (
                <span
                  role="button"
                  tabIndex={0}
                  aria-label="清除选择"
                  onClick={(event) => {
                    event.stopPropagation();
                    onChange(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      event.stopPropagation();
                      onChange(null);
                    }
                  }}
                  className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X aria-hidden className="h-3.5 w-3.5" />
                </span>
              ) : null}
              <ChevronsUpDown aria-hidden className="h-4 w-4 text-muted-foreground" />
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-2" align="start">
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="输入用户名搜索…"
            data-testid={`${testId}-input`}
            className="mb-2 h-8"
            autoFocus
          />
          <div className="max-h-60 overflow-y-auto">
            {loading ? (
              <div className="flex items-center justify-center py-6 text-xs text-muted-foreground">
                <LoaderCircle aria-hidden className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                搜索中…
              </div>
            ) : options.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">没有匹配的用户</p>
            ) : (
              <ul role="listbox" className="space-y-0.5">
                {options.map((item) => {
                  const isDisabled = Boolean(item.disabledReason);
                  const isSelected = value === item.id;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        aria-disabled={isDisabled || undefined}
                        disabled={isDisabled}
                        data-testid={`${testId}-option-${item.id}`}
                        onClick={() => handleSelect(item)}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                          isDisabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-accent hover:text-accent-foreground',
                          isSelected && !isDisabled && 'bg-accent/70 font-medium'
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <UserAvatar username={item.username} size="sm" />
                          <span className="truncate">{item.username}</span>
                          {item.disabledReason ? (
                            <span className="shrink-0 text-xs text-muted-foreground">({item.disabledReason})</span>
                          ) : null}
                        </span>
                        <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                          {formatNumber(item.credits)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
