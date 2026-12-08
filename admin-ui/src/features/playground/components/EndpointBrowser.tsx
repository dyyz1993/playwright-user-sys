import { ChevronDown, ChevronRight, FlaskConical, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { ENDPOINT_GROUP_LABEL, ENDPOINT_GROUPS, ENDPOINT_METHOD_TONE } from '../constants';
import type { PlaygroundEndpoint, PlaygroundGroup } from '../types';

export type EndpointBrowserProps = {
  endpoints: PlaygroundEndpoint[];
  selectedId: string;
  onSelect: (id: string) => void;
  /** 实时画面面板打开着时目录收窄：只留方法和路径，端点名称藏起来（悬停 title 还能看） */
  compact?: boolean;
};

const TRIGGER_CLASS =
  'flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';

const ITEM_CLASS =
  'flex w-full items-center gap-1.5 rounded-md border-l-2 border-transparent py-1.5 pr-1.5 pl-2 text-left text-xs outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50';

/**
 * 列表区的高度上限要加在 viewport 上（加在 ScrollArea 根上不会滚动）。
 * Radix 给 viewport 里包了一层 display: table，内容的最小宽度会把它撑开：目录收窄到 240px 时最长的路径
 * 没法缩成省略号、会被裁掉一截，所以把那一层改回 block，让每一行按视口宽度排。
 */
const LIST_CLASS =
  '-mx-3 mt-2 [&>[data-radix-scroll-area-viewport]]:max-h-[62vh] [&>[data-radix-scroll-area-viewport]>div]:!block';

/** 端点浏览器：平板与桌面是搜索 + 按分组折叠的列表；手机上收成一个分组下拉 */
export function EndpointBrowser({ endpoints, selectedId, onSelect, compact = false }: EndpointBrowserProps) {
  const [query, setQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Partial<Record<PlaygroundGroup, boolean>>>({});
  const keyword = query.trim().toLowerCase();
  const searching = keyword !== '';

  // 输入即过滤：匹配路径、名称，不区分大小写
  const matches = useMemo(
    () =>
      endpoints.filter(
        (item) => !keyword || item.path.toLowerCase().includes(keyword) || item.summary.toLowerCase().includes(keyword)
      ),
    [endpoints, keyword]
  );

  return (
    <div className="min-w-0">
      {/* 手机：分组下拉 */}
      <Card className="gap-4 py-5 md:hidden">
        <CardHeader>
          <h2 className="text-base font-semibold text-foreground">端点</h2>
        </CardHeader>
        <CardContent>
          <Select value={selectedId} onValueChange={onSelect}>
            <SelectTrigger className="w-full" aria-label="端点" data-testid="playground-endpoint-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ENDPOINT_GROUPS.map((group) => (
                <SelectGroup key={group}>
                  <SelectLabel>{ENDPOINT_GROUP_LABEL[group]}</SelectLabel>
                  {endpoints
                    .filter((item) => item.group === group)
                    .map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.summary} · {item.method} {item.path}
                      </SelectItem>
                    ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {/* 平板与桌面：搜索 + 分组列表 */}
      <Card className="hidden gap-4 py-5 md:block" data-testid="playground-endpoint-browser">
        <CardHeader className="px-3">
          <h2 className="text-base font-semibold text-foreground">端点</h2>
        </CardHeader>
        <CardContent className="px-3">
          <div className="relative">
            <Search aria-hidden className="absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                // Esc 清空搜索框
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setQuery('');
                }
              }}
              placeholder="搜索端点"
              aria-label="搜索端点"
              className="pl-8"
              data-testid="playground-endpoint-search"
            />
          </div>

          <ScrollArea className={LIST_CLASS}>
            {ENDPOINT_GROUPS.map((group) => {
              const items = matches.filter((item) => item.group === group);
              if (items.length === 0) return null;
              // 搜索时所有分组强制展开
              const open = searching || collapsedGroups[group] !== true;
              const ChevronIcon = open ? ChevronDown : ChevronRight;
              return (
                <Collapsible
                  key={group}
                  open={open}
                  onOpenChange={(next) => setCollapsedGroups((prev) => ({ ...prev, [group]: !next }))}
                  data-testid="playground-endpoint-group"
                  data-group={group}
                >
                  <h2 className="mt-1 first:mt-0">
                    <CollapsibleTrigger className={TRIGGER_CLASS}>
                      <ChevronIcon aria-hidden className="h-3.5 w-3.5 shrink-0" />
                      {ENDPOINT_GROUP_LABEL[group]}
                      <span className="tabular-nums">({items.length})</span>
                    </CollapsibleTrigger>
                  </h2>
                  <CollapsibleContent>
                    <ul className="mb-1 space-y-0.5">
                      {items.map((item) => {
                        const isSelected = item.id === selectedId;
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              data-testid="playground-endpoint-item"
                              data-endpoint-id={item.id}
                              aria-current={isSelected ? 'true' : undefined}
                              title={`${item.method} ${item.path} ${item.summary}`}
                              onClick={() => onSelect(item.id)}
                              className={cn(ITEM_CLASS, isSelected && 'border-primary bg-primary/10')}
                            >
                              <StatusBadge tone={ENDPOINT_METHOD_TONE[item.method]}>{item.method}</StatusBadge>
                              {/* 路径等宽、单行截断，悬停 title 看全文 */}
                              <code className="min-w-0 flex-1 truncate font-mono text-foreground">{item.path}</code>
                              {/* 选中项里的次要文字用 neutral-text（muted-foreground 压在选中淡底上对比度不够） */}
                              {compact ? null : (
                                <span
                                  className={cn('shrink-0 text-muted-foreground', isSelected && 'text-neutral-text')}
                                >
                                  {item.summary}
                                </span>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              );
            })}

            {matches.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-xs text-muted-foreground">
                <FlaskConical aria-hidden className="h-8 w-8" />
                没有匹配的端点
              </div>
            ) : null}
          </ScrollArea>
        </CardContent>
      </Card>
    </div>
  );
}
