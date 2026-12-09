import { CircleAlert, ChevronsUpDown, X } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { UserAvatar } from './UserAvatar';
import { UserSelectDropdown, type UserSelectDropdownState } from './UserSelectDropdown';

export type UserOption = {
  id: number;
  username: string;
  credits: number;
  /** 有值时这一项不可选，并在选项里显示这段文字（例如 Playground 的「没有 API Key」）；不传就是正常可选 */
  disabledReason?: string;
};

export type UserSelectProps = {
  value: number | null;
  onChange: (id: number | null) => void;
  placeholder?: string;
  disabled?: boolean;
  testId?: string;
  /** 按关键字搜用户。调用方在自己的 api.ts 里实现（GET /api/admin/users?search=…&limit=20）；每一项都要带上 credits（充值对话框要显示） */
  onSearch: (keyword: string, signal: AbortSignal) => Promise<UserOption[]>;
  /** 按 ID 回显用户名（GET /api/admin/users/{id}）；找不到返回 null */
  onLookup: (id: number, signal: AbortSignal) => Promise<UserOption | null>;
};

const SEARCH_DEBOUNCE_MS = 300;
const MAX_OPTIONS = 20;
const LOOKUP_FAILED_TEXT = '用户信息加载失败';

/** 一轮搜索的结果。keyword 是这一轮的关键字（去掉首尾空格） */
type SearchSnapshot =
  | { kind: 'idle' }
  | { kind: 'error'; keyword: string }
  | { kind: 'done'; keyword: string; options: UserOption[] };

/** 回显一个 id 的结论：查过就记下来，同一个 id 不会因为重渲染一遍遍重发；error 可以重试 */
type LookupOutcome = 'not-found' | 'error';

/** 第一个可选项的下标（带 disabledReason 的不算）；都不可选是 -1 */
function firstEnabledIndex(options: UserOption[]): number {
  return options.findIndex((item) => !item.disabledReason);
}

export function UserSelect({
  value,
  onChange,
  placeholder = '搜索并选择用户…',
  disabled = false,
  testId = 'user-select',
  onSearch,
  onLookup,
}: UserSelectProps) {
  const listId = useId();
  // 请求函数放在 ref 里：调用方每次渲染传进来新的函数，不会让下面的 effect 重跑
  const onSearchRef = useRef(onSearch);
  const onLookupRef = useRef(onLookup);
  onSearchRef.current = onSearch;
  onLookupRef.current = onLookup;

  const triggerRef = useRef<HTMLButtonElement>(null);
  /** 按这个关的下拉不回焦到触发按钮（焦点已经交给浏览器移去别处） */
  const skipReturnFocusRef = useRef(false);
  /** 点「重试」时置位：这一轮跳过防抖立刻发 */
  const skipDebounceRef = useRef(false);

  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [search, setSearch] = useState<SearchSnapshot>({ kind: 'idle' });
  const [cache, setCache] = useState<Record<number, UserOption>>({});
  const [lookupOutcomes, setLookupOutcomes] = useState<Record<number, LookupOutcome>>({});
  const [activeIndex, setActiveIndex] = useState(-1);
  /** 点「重试」时 +1：同一个关键字重新搜一轮 */
  const [retryTick, setRetryTick] = useState(0);
  /** 正在进行的那个回显请求（同一时间最多一个） */
  const lookupRequestRef = useRef<{ id: number; controller: AbortController } | null>(null);

  const trimmedKeyword = keyword.trim();
  const selected = value !== null ? cache[value] : undefined;
  const lookupOutcome = value !== null ? lookupOutcomes[value] : undefined;
  // 这一轮的结果就是当前关键字的才拿来展示；关键字变了而新一轮还没回来时按「加载中」显示
  const isCurrent = search.kind !== 'idle' && search.keyword === trimmedKeyword;
  const options = search.kind === 'done' && isCurrent ? search.options : [];
  const activeItem = activeIndex >= 0 ? options[activeIndex] : undefined;
  const lookupFailed = value !== null && !selected && lookupOutcome === 'error';

  // 搜索：打开下拉或关键字变了，停顿 300ms 后发一轮；输入继续变就把还没发出去的 / 在途的那一轮作废
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const delay = skipDebounceRef.current ? 0 : SEARCH_DEBOUNCE_MS;
    skipDebounceRef.current = false;
    const timer = window.setTimeout(() => {
      void onSearchRef.current(trimmedKeyword, controller.signal).then(
        (items) => {
          if (controller.signal.aborted) return;
          const nextOptions = items.slice(0, MAX_OPTIONS);
          setSearch({ kind: 'done', keyword: trimmedKeyword, options: nextOptions });
          setCache((prev) => {
            const next = { ...prev };
            for (const item of items) next[item.id] = item;
            return next;
          });
          setActiveIndex(firstEnabledIndex(nextOptions));
        },
        () => {
          if (controller.signal.aborted) return;
          setSearch({ kind: 'error', keyword: trimmedKeyword });
        }
      );
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, trimmedKeyword, retryTick]);

  // 回显：选中的 id 还没有缓存时查一次。结果（查到 / 不存在 / 出错）都记下来，同一个 id 不再重发；
  // 返回的用户和要查的 id 对不上也按「没查到」记，不能当成回显成功。
  // 搜索结果回来会改动 cache、让这个 effect 重跑，所以在途的请求要单独记着：重跑时不重复发
  useEffect(() => {
    if (value === null || cache[value] || lookupOutcomes[value]) return;
    const id = value;
    if (lookupRequestRef.current?.id === id) return;
    const controller = new AbortController();
    lookupRequestRef.current = { id, controller };
    void onLookupRef.current(id, controller.signal).then(
      (found) => {
        if (controller.signal.aborted) return;
        lookupRequestRef.current = null;
        if (found && Number(found.id) === id) {
          const user: UserOption = { ...found, id };
          setCache((prev) => ({ ...prev, [id]: user }));
        } else {
          setLookupOutcomes((prev) => ({ ...prev, [id]: 'not-found' }));
        }
      },
      () => {
        if (controller.signal.aborted) return;
        lookupRequestRef.current = null;
        setLookupOutcomes((prev) => ({ ...prev, [id]: 'error' }));
      }
    );
  }, [value, cache, lookupOutcomes]);

  // 换了人、或者组件卸载：放弃还没回来的那个回显请求
  useEffect(
    () => () => {
      lookupRequestRef.current?.controller.abort();
      lookupRequestRef.current = null;
    },
    [value]
  );

  // 用方向键走到列表外面去的那一项要滚回可见范围
  const activeOptionDomId = activeItem ? `${listId}-option-${activeItem.id}` : undefined;
  useEffect(() => {
    if (!open || !activeOptionDomId) return;
    document.getElementById(activeOptionDomId)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeOptionDomId]);

  const handleOpenChange = (next: boolean) => {
    if (next) setActiveIndex(firstEnabledIndex(options));
    setOpen(next);
  };

  const select = (item: UserOption) => {
    if (item.disabledReason) return;
    setCache((prev) => ({ ...prev, [item.id]: item }));
    onChange(item.id);
    // 选中后立刻把焦点放回触发按钮（B0/C0：下拉收起、焦点回到触发按钮），并跳过关闭动画后
    // Radix 的回焦——调用方要在 onChange 之后把焦点挪到自己的字段（充值对话框的金额框），不能被抢回去
    skipReturnFocusRef.current = true;
    triggerRef.current?.focus();
    setOpen(false);
  };

  /** 在可选项之间移动高亮；走到头绕回来 */
  const moveActive = (step: 1 | -1) => {
    const enabled = options.map((item, index) => (item.disabledReason ? -1 : index)).filter((index) => index >= 0);
    if (enabled.length === 0) return;
    const position = enabled.indexOf(activeIndex);
    const from = position === -1 ? (step === 1 ? -1 : 0) : position;
    setActiveIndex(enabled[(from + step + enabled.length) % enabled.length]);
  };

  const retrySearch = () => {
    skipDebounceRef.current = true;
    setRetryTick((tick) => tick + 1);
  };

  const retryLookup = () => {
    if (value === null) return;
    const id = value;
    setLookupOutcomes((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  /** 按 Tab 离开搜索框：下拉收起，焦点从触发按钮继续往后走 */
  const leaveOnTab = () => {
    // Radix 的下拉里 Tab 只在内部绕圈，出不去。先把焦点挪回触发按钮（浏览器的默认行为会接着移到
    // 下一个可聚焦元素），再收起下拉；收起后的回焦要把这一下让开
    skipReturnFocusRef.current = true;
    triggerRef.current?.focus();
    setOpen(false);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 输入法组字期间的按键（选词的回车等）不归这里管
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === 'Enter') {
      // 回车只用来选中高亮项，不交给外层表单去提交
      event.preventDefault();
      if (activeItem && !activeItem.disabledReason) select(activeItem);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === 'Tab') {
      leaveOnTab();
    }
  };

  const triggerLabel = selected
    ? `选择用户：${selected.username}`
    : value === null
      ? `选择用户：${placeholder}`
      : lookupOutcome === 'not-found'
        ? '选择用户：用户不存在'
        : lookupOutcome === 'error'
          ? `选择用户：用户 #${value}，${LOOKUP_FAILED_TEXT}`
          : `选择用户：用户 #${value}`;

  let dropdownState: UserSelectDropdownState;
  if (search.kind === 'error' && isCurrent) {
    dropdownState = { kind: 'searchFailed', onRetry: retrySearch };
  } else if (options.length === 0 && search.kind === 'done' && isCurrent) {
    dropdownState = { kind: 'empty' };
  } else if (options.length === 0) {
    dropdownState = { kind: 'loading' };
  } else {
    dropdownState = {
      kind: 'options',
      options,
      activeIndex,
      selectedId: value,
      onSelect: select,
    };
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverAnchor asChild>
        {/* 触发按钮和清除按钮是并排的两个按钮（能交互的控件不能嵌在一起）；外面这一层只负责把它们连成一个控件 */}
        <div data-testid={testId} className="flex w-full">
          <PopoverTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="outline"
              role="combobox"
              aria-label={triggerLabel}
              aria-invalid={lookupFailed || undefined}
              title={lookupFailed ? LOOKUP_FAILED_TEXT : undefined}
              disabled={disabled}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' && !open) {
                  event.preventDefault();
                  handleOpenChange(true);
                }
              }}
              className={cn('h-9 min-w-0 flex-1 justify-between px-3 font-normal', value !== null && 'rounded-r-none')}
            >
              {/* 占位文字和「用户 #id」「用户不存在」用 neutral-text，不用 muted-foreground：
                  指针停在按钮上时底色是 --accent，muted-foreground 压上去浅色主题只有 4.39:1，neutral-text 是 6.82:1
                  （深色主题两者同值） */}
              {selected ? (
                <span className="flex min-w-0 items-center gap-2">
                  <UserAvatar username={selected.username} size="sm" />
                  <span className="truncate">{selected.username}</span>
                </span>
              ) : value !== null ? (
                <span className="flex min-w-0 items-center gap-1.5 text-neutral-text">
                  {lookupOutcome === 'not-found' || lookupOutcome === 'error' ? (
                    <CircleAlert
                      aria-hidden
                      className={cn(
                        'h-4 w-4 shrink-0',
                        lookupOutcome === 'error' ? 'text-destructive' : 'text-warning-text'
                      )}
                    />
                  ) : null}
                  <span className="truncate">{lookupOutcome === 'not-found' ? '用户不存在' : `用户 #${value}`}</span>
                </span>
              ) : (
                <span className="truncate text-neutral-text">{placeholder}</span>
              )}
              <ChevronsUpDown aria-hidden className="ml-2 h-4 w-4 shrink-0 text-muted-foreground" />
            </Button>
          </PopoverTrigger>
          {value !== null ? (
            <Button
              type="button"
              variant="outline"
              aria-label="清除选择"
              disabled={disabled}
              // 点下去 value 变 null、本按钮马上从 DOM 里消失：同步把焦点交给触发按钮（放进
              // effect 就晚了，焦点会丢到页面上去）。单行写法是守住本文件 300 行代码上限
              onClick={() => (onChange(null), triggerRef.current?.focus())}
              className="-ml-px h-9 w-8 shrink-0 rounded-l-none px-0 text-muted-foreground hover:text-foreground"
            >
              <X aria-hidden className="h-3.5 w-3.5" />
            </Button>
          ) : null}
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        aria-label="选择用户"
        className="w-[var(--radix-popover-trigger-width)] p-2"
        onCloseAutoFocus={(event) => {
          if (!skipReturnFocusRef.current) return;
          skipReturnFocusRef.current = false;
          event.preventDefault();
        }}
      >
        <UserSelectDropdown
          testId={testId}
          listId={listId}
          keyword={keyword}
          onKeywordChange={setKeyword}
          onKeyDown={handleInputKeyDown}
          activeOptionId={activeOptionDomId}
          state={dropdownState}
          lookupFailure={lookupFailed ? { message: LOOKUP_FAILED_TEXT, onRetry: retryLookup } : undefined}
        />
      </PopoverContent>
    </Popover>
  );
}
