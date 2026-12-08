import { CircleAlert, LoaderCircle, RotateCw, Search, X } from 'lucide-react';
import { type KeyboardEvent, type RefObject, useRef, useState } from 'react';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { RechargeUserOption } from '../types';

export type RechargeUserSelectProps = {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  value: RechargeUserOption | null;
  onSelect: (user: RechargeUserOption | null) => void;
  onSearch: (keyword: string, signal: AbortSignal) => Promise<RechargeUserOption[]>;
  dropdownOpen: boolean;
  onDropdownOpenChange: (open: boolean) => void;
  disabled?: boolean;
  testId?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
};

const SEARCH_DEBOUNCE_MS = 300;

export function RechargeUserSelect({
  id,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  value,
  onSelect,
  onSearch,
  dropdownOpen,
  onDropdownOpenChange,
  disabled = false,
  testId = 'quick-recharge-user',
  inputRef,
}: RechargeUserSelectProps) {
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [options, setOptions] = useState<RechargeUserOption[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [hasSearched, setHasSearched] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const cancelPending = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
  };

  const executeSearch = async (term: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setLoadError(false);
    try {
      const items = await onSearch(term, controller.signal);
      if (controller.signal.aborted) return;
      setOptions(items.slice(0, 20));
      setHasSearched(true);
      setActiveIndex(items.length > 0 ? 0 : -1);
    } catch {
      if (controller.signal.aborted) return;
      setOptions([]);
      setLoadError(true);
      setHasSearched(true);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  };

  const scheduleSearch = (nextKeyword: string) => {
    cancelPending();
    onDropdownOpenChange(true);
    setLoadError(false);
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void executeSearch(nextKeyword);
    }, SEARCH_DEBOUNCE_MS);
  };

  const handleSelectOption = (item: RechargeUserOption) => {
    cancelPending();
    onDropdownOpenChange(false);
    setKeyword('');
    setOptions([]);
    setActiveIndex(-1);
    setLoadError(false);
    setHasSearched(false);
    onSelect(item);
  };

  const handleClear = () => {
    cancelPending();
    setKeyword('');
    setOptions([]);
    onDropdownOpenChange(false);
    setActiveIndex(-1);
    setLoadError(false);
    setHasSearched(false);
    onSelect(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      if (dropdownOpen) {
        event.preventDefault();
        event.stopPropagation();
        onDropdownOpenChange(false);
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!dropdownOpen && options.length > 0) {
        onDropdownOpenChange(true);
      }
      setActiveIndex((prev) => (options.length === 0 ? -1 : (prev + 1) % options.length));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.length === 0) return;
      setActiveIndex((prev) => (prev <= 0 ? options.length - 1 : prev - 1));
      return;
    }
    if (event.key === 'Enter' && dropdownOpen && activeIndex >= 0 && options[activeIndex]) {
      event.preventDefault();
      handleSelectOption(options[activeIndex]);
    }
  };

  if (value) {
    return (
      <div
        data-testid={testId}
        className="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-muted/40 px-3 text-sm"
      >
        <span className="flex min-w-0 items-center gap-2">
          <UserAvatar username={value.username} size="sm" />
          <span className="truncate font-medium text-foreground">{value.username}</span>
        </span>
        <button
          type="button"
          aria-label="清除选择"
          disabled={disabled}
          onClick={handleClear}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
        >
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid={testId}
      className="relative w-full"
      onBlur={(event) => {
        const nextFocus = event.relatedTarget;
        if (nextFocus instanceof Node && containerRef.current?.contains(nextFocus)) return;
        onDropdownOpenChange(false);
      }}
    >
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          id={id}
          ref={inputRef}
          value={keyword}
          disabled={disabled}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          data-testid={`${testId}-input`}
          role="combobox"
          aria-expanded={dropdownOpen}
          aria-autocomplete="list"
          autoComplete="off"
          placeholder="输入用户名或邮箱搜索"
          className="pl-9"
          onChange={(event) => {
            const next = event.target.value;
            setKeyword(next);
            scheduleSearch(next);
          }}
          onFocus={() => {
            if (hasSearched || loading || loadError) {
              onDropdownOpenChange(true);
            }
          }}
          onKeyDown={handleKeyDown}
        />
      </div>

      {dropdownOpen ? (
        <div className="absolute inset-x-0 top-full z-20 mt-1.5 max-h-[40vh] overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-5 text-xs text-muted-foreground">
              <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />
              <span>加载中…</span>
            </div>
          ) : loadError ? (
            <div className="flex items-center justify-between gap-2 px-3 py-3 text-xs text-destructive-text">
              <span className="flex items-center gap-1.5">
                <CircleAlert aria-hidden className="h-4 w-4 shrink-0" />
                用户列表加载失败
              </span>
              <Button type="button" variant="outline" size="xs" onClick={() => void executeSearch(keyword)}>
                <RotateCw aria-hidden className="h-3 w-3" />
                重试
              </Button>
            </div>
          ) : hasSearched && options.length === 0 ? (
            <p className="py-5 text-center text-xs text-muted-foreground">没有匹配的用户</p>
          ) : options.length > 0 ? (
            <ul role="listbox" className="space-y-0.5">
              {options.map((item, idx) => (
                <li key={item.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === activeIndex}
                    data-testid={`${testId}-option-${item.id}`}
                    data-user-id={item.id}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => handleSelectOption(item)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-sm px-2.5 py-2 text-left text-sm transition-colors',
                      idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/70'
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <UserAvatar username={item.username} size="sm" />
                      <span className="truncate">{item.username}</span>
                    </span>
                    <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                      {`积分 ${formatNumber(item.credits)}`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
