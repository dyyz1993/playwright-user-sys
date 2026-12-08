import { RotateCcw, Search, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export type FilterBarProps = {
  onReset?: () => void;
  children: ReactNode;
  testId?: string;
};

export function FilterBar({ onReset, children, testId }: FilterBarProps) {
  return (
    <div data-testid={testId} className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      {children}
      {onReset ? (
        <Button type="button" variant="ghost" size="sm" onClick={onReset} className="self-start sm:self-auto">
          <RotateCcw aria-hidden className="h-3.5 w-3.5" />
          清除筛选
        </Button>
      ) : null}
    </div>
  );
}

export type SearchInputProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  testId?: string;
};

export function SearchInput({ value, onChange, placeholder = '搜索…', testId }: SearchInputProps) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    if (draft === value) return;
    const timer = window.setTimeout(() => onChange(draft), 300);
    return () => window.clearTimeout(timer);
  }, [draft, value, onChange]);

  return (
    <div className="relative w-full sm:w-64">
      <Search
        aria-hidden
        className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={placeholder}
        data-testid={testId}
        className="h-9 pl-8 pr-8"
      />
      {draft ? (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => {
            setDraft('');
            onChange('');
          }}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

const ALL_VALUE = '__all__';

export type SelectFilterOption<T extends string> = {
  value: T | undefined;
  label: string;
  count?: number;
};

export type SelectFilterProps<T extends string> = {
  label: string;
  value: T | undefined;
  onChange: (value: T | undefined) => void;
  options: SelectFilterOption<T>[];
  placeholder?: string;
  testId?: string;
};

export function SelectFilter<T extends string>({
  label,
  value,
  onChange,
  options,
  placeholder,
  testId,
}: SelectFilterProps<T>) {
  const current = options.find((opt) => opt.value === value);
  return (
    <Select
      value={value ?? ALL_VALUE}
      onValueChange={(next) => {
        if (next === ALL_VALUE) {
          onChange(undefined);
          return;
        }
        const matched = options.find((opt) => opt.value === next);
        onChange(matched?.value);
      }}
    >
      <SelectTrigger
        data-testid={testId}
        aria-label={`${label}：${current?.label ?? placeholder ?? '全部'}`}
        className="h-9 w-full sm:w-auto sm:min-w-36"
      >
        <span className="truncate">
          {label}：{current?.label ?? placeholder ?? '全部'}
        </span>
      </SelectTrigger>
      <SelectContent>
        {options.map((opt) => (
          <SelectItem key={opt.value ?? ALL_VALUE} value={opt.value ?? ALL_VALUE}>
            <span>{opt.label}</span>
            {opt.count !== undefined ? <span className="ml-2 text-xs text-muted-foreground">({opt.count})</span> : null}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export type DateRangePreset = 'all' | 'today' | 'yesterday' | 'week' | 'month' | 'custom';

const DEFAULT_DATE_OPTIONS: { value: DateRangePreset; label: string }[] = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: 'yesterday', label: '昨天' },
  { value: 'week', label: '最近 7 天' },
  { value: 'month', label: '最近 30 天' },
  { value: 'custom', label: '自定义' },
];

export type DateRangeSelectProps = {
  value: DateRangePreset;
  onChange: (value: DateRangePreset) => void;
  options?: { value: DateRangePreset; label: string; count?: number }[];
  custom?: ReactNode;
  testId?: string;
};

export function DateRangeSelect({
  value,
  onChange,
  options = DEFAULT_DATE_OPTIONS,
  custom,
  testId,
}: DateRangeSelectProps) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={testId}>
      <Select value={value} onValueChange={(next) => onChange(next as DateRangePreset)}>
        <SelectTrigger
          aria-label={`日期范围：${options.find((opt) => opt.value === value)?.label ?? value}`}
          className="h-9 w-full sm:w-auto sm:min-w-32"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              <span>{opt.label}</span>
              {opt.count !== undefined ? (
                <span className="ml-2 text-xs text-muted-foreground">({opt.count})</span>
              ) : null}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {value === 'custom' && custom ? custom : null}
    </div>
  );
}
