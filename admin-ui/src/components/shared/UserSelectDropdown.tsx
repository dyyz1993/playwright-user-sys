import { CircleAlert, LoaderCircle, RotateCw } from 'lucide-react';
import { type KeyboardEvent, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { UserAvatar } from './UserAvatar';
import type { UserOption } from './UserSelect';

const SEARCH_FAILED_TEXT = '用户列表加载失败';

/** 下拉的主体这一刻显示什么 */
export type UserSelectDropdownState =
  | { kind: 'loading' }
  | { kind: 'searchFailed'; onRetry: () => void }
  | { kind: 'empty' }
  | {
      kind: 'options';
      options: UserOption[];
      /** 键盘高亮的那一项（只跟着方向键走） */
      activeIndex: number;
      selectedId: number | null;
      onSelect: (item: UserOption) => void;
    };

export type UserSelectDropdownProps = {
  testId: string;
  listId: string;
  keyword: string;
  onKeywordChange: (keyword: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** 此刻高亮的那个选项的 DOM id，给输入框的 aria-activedescendant 用 */
  activeOptionId: string | undefined;
  state: UserSelectDropdownState;
  /** 已选用户的回显请求失败时，在搜索框下面多显示的一行（文字由 UserSelect 给） */
  lookupFailure?: { message: string; onRetry: () => void };
};

/**
 * 失败的那一行：说明 +「重试」。
 * 下拉可能很窄（会话页的选择器只有 192px）：放不下时让「重试」换到下一行，文案不截断
 */
function failureRow(text: string, onRetry: () => void) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-2 py-2.5 text-xs text-destructive-text"
    >
      <span className="flex items-center gap-1.5">
        <CircleAlert aria-hidden className="h-4 w-4 shrink-0" />
        {text}
      </span>
      <Button type="button" variant="outline" size="xs" onClick={onRetry} className="ml-auto shrink-0 text-foreground">
        <RotateCw aria-hidden className="h-3 w-3" />
        重试
      </Button>
    </div>
  );
}

/** 用户选择器的下拉主体：搜索框 + 一行状态（加载中 / 没有匹配 / 失败）或候选列表。请求、防抖、键盘都不在这里 */
export function UserSelectDropdown({
  testId,
  listId,
  keyword,
  onKeywordChange,
  onKeyDown,
  activeOptionId,
  state,
  lookupFailure,
}: UserSelectDropdownProps) {
  const list = state.kind === 'options' ? state : null;
  const searchInputRef = useRef<HTMLInputElement>(null);
  /** 点了「重试」之后这一行马上会被结果替换掉，带着焦点的按钮跟着消失：先把焦点交还给搜索框 */
  const retryThenRefocus = (retry: () => void) => () => {
    retry();
    searchInputRef.current?.focus();
  };
  return (
    <>
      <Input
        ref={searchInputRef}
        value={keyword}
        onChange={(event) => onKeywordChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="输入用户名或邮箱搜索"
        aria-label="搜索用户"
        aria-controls={list ? listId : undefined}
        aria-activedescendant={activeOptionId}
        autoComplete="off"
        data-testid={`${testId}-input`}
        className="mb-2 h-8"
        autoFocus
      />
      {lookupFailure ? (
        <div className="mb-2">{failureRow(lookupFailure.message, retryThenRefocus(lookupFailure.onRetry))}</div>
      ) : null}
      <div className="max-h-60 overflow-y-auto">
        {state.kind === 'searchFailed' ? (
          failureRow(SEARCH_FAILED_TEXT, retryThenRefocus(state.onRetry))
        ) : state.kind === 'empty' ? (
          <p className="py-6 text-center text-xs text-muted-foreground">没有匹配的用户</p>
        ) : !list ? (
          <div role="status" className="flex items-center justify-center gap-1.5 py-6 text-xs text-muted-foreground">
            <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />
            加载中…
          </div>
        ) : (
          // option 直接挂在 listbox 下面，中间不包 <li>：<li> 不是 listbox 允许的子角色，包一层之后
          // option 的父角色就断了（axe 的 aria-required-children / aria-required-parent / listitem 是同一个根因）
          <div role="listbox" id={listId} aria-label="用户列表" className="space-y-0.5">
            {list.options.map((item, index) => {
              const isDisabled = Boolean(item.disabledReason);
              const isActive = index === list.activeIndex && !isDisabled;
              // 高亮只跟着键盘走，鼠标悬停只有 hover 样式：列表在指针不动的时候重绘（例如点完「重试」），
              // 浏览器会补发鼠标事件，悬停跟随会把键盘刚移过去的高亮抢回来
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  id={`${listId}-option-${item.id}`}
                  aria-selected={list.selectedId === item.id}
                  aria-disabled={isDisabled || undefined}
                  disabled={isDisabled}
                  tabIndex={-1}
                  data-user-id={item.id}
                  data-testid={`${testId}-option-${item.id}`}
                  onClick={() => list.onSelect(item)}
                  className={cn(
                    'group flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                    isDisabled && 'cursor-not-allowed opacity-50',
                    isActive && 'bg-accent text-accent-foreground',
                    !isDisabled && !isActive && 'hover:bg-accent hover:text-accent-foreground',
                    list.selectedId === item.id && 'font-medium'
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <UserAvatar username={item.username} size="sm" />
                    <span className="truncate">{item.username}</span>
                    {item.disabledReason ? (
                      <span className="shrink-0 text-xs text-muted-foreground">({item.disabledReason})</span>
                    ) : null}
                  </span>
                  {/* 积分数平时是 muted-foreground；高亮 / 悬停时底色是 --accent，muted-foreground 压上去浅色主题
                      只有 4.39:1，所以跟着整行的文字一起换色 */}
                  <span
                    className={cn(
                      'shrink-0 font-mono text-xs tabular-nums',
                      isDisabled
                        ? 'text-muted-foreground'
                        : isActive
                          ? 'text-accent-foreground'
                          : 'text-muted-foreground group-hover:text-accent-foreground'
                    )}
                  >
                    {formatNumber(item.credits)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
