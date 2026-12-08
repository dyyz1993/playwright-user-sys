import { LoaderCircle, Server, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCurrentUser } from '@/api/queries';
import { searchMachines, searchUsers, type SearchMachine, type SearchUser } from '@/api/search';
import { NAV_ITEMS } from '@/app/nav';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

type SearchMode = 'default' | 'users' | 'machines';

export type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const navigate = useNavigate();
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === 'admin';

  const [mode, setMode] = useState<SearchMode>('default');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [users, setUsers] = useState<SearchUser[]>([]);
  const [machines, setMachines] = useState<SearchMachine[]>([]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) {
      setMode('default');
      setQuery('');
      setUsers([]);
      setMachines([]);
      setLoading(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || mode === 'default') return;
    const trimmed = query.trim();
    if (!trimmed) {
      setUsers([]);
      setMachines([]);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      const task =
        mode === 'users'
          ? searchUsers(trimmed, controller.signal).then(setUsers)
          : searchMachines(trimmed, controller.signal).then(setMachines);
      void task
        .catch(() => {
          // ignore abort / search errors in palette
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, mode, query]);

  const visibleNav = NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin);

  const goTo = (to: string) => {
    onOpenChange(false);
    void navigate(to);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="command-palette" className="overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="sr-only">
          <DialogTitle>命令面板</DialogTitle>
          <DialogDescription>快速跳转页面、查找用户或机器</DialogDescription>
        </DialogHeader>
        <Command shouldFilter={mode === 'default'}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={
              mode === 'users'
                ? '输入用户名查找…'
                : mode === 'machines'
                  ? '输入主机名或 IP 查找…'
                  : '输入页面名称或快捷动作…'
            }
          />
          <CommandList className="max-h-none">
            {mode === 'default' ? (
              <>
                <CommandEmpty>没有找到匹配项</CommandEmpty>
                <CommandGroup heading="页面">
                  {visibleNav.map((item) => {
                    const Icon = item.icon;
                    return (
                      <CommandItem
                        key={item.to}
                        value={`${item.label} ${(item.keywords ?? []).join(' ')}`}
                        onSelect={() => goTo(item.to)}
                      >
                        <Icon aria-hidden className="h-4 w-4" />
                        <span>{item.label}</span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
                {isAdmin ? (
                  <CommandGroup heading="快捷动作">
                    <CommandItem
                      value="查找用户 search users"
                      onSelect={() => {
                        setMode('users');
                        setQuery('');
                      }}
                    >
                      <Users aria-hidden className="h-4 w-4" />
                      <span>查找用户…</span>
                    </CommandItem>
                    <CommandItem
                      value="查找机器 search machines"
                      onSelect={() => {
                        setMode('machines');
                        setQuery('');
                      }}
                    >
                      <Server aria-hidden className="h-4 w-4" />
                      <span>查找机器…</span>
                    </CommandItem>
                  </CommandGroup>
                ) : null}
              </>
            ) : loading ? (
              <div className="flex items-center justify-center py-6 text-xs text-muted-foreground">
                <LoaderCircle aria-hidden className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                搜索中…
              </div>
            ) : mode === 'users' ? (
              <CommandGroup heading="用户结果">
                {users.length === 0 ? (
                  <div className="py-6 text-center text-xs text-muted-foreground">
                    {query.trim() ? '没有找到匹配的用户' : '输入用户名关键字开始搜索'}
                  </div>
                ) : (
                  users.map((u) => (
                    <CommandItem key={u.id} value={u.username} onSelect={() => goTo(`/users?user=${u.id}`)}>
                      <Users aria-hidden className="h-4 w-4" />
                      <span>{u.username}</span>
                    </CommandItem>
                  ))
                )}
              </CommandGroup>
            ) : (
              <CommandGroup heading="机器结果">
                {machines.length === 0 ? (
                  <div className="py-6 text-center text-xs text-muted-foreground">
                    {query.trim() ? '没有找到匹配的机器' : '输入主机名或 IP 开始搜索'}
                  </div>
                ) : (
                  machines.map((m) => (
                    <CommandItem
                      key={m.id}
                      value={`${m.hostname} ${m.ip}`}
                      onSelect={() => goTo(`/machines?machine=${m.id}`)}
                    >
                      <Server aria-hidden className="h-4 w-4" />
                      <span>{m.hostname}</span>
                      <span className="ml-auto font-mono text-xs text-muted-foreground">{m.ip}</span>
                    </CommandItem>
                  ))
                )}
              </CommandGroup>
            )}
          </CommandList>
          <div className="flex items-center justify-between border-t bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <span>↑↓ 选择 · 回车执行 · Esc 关闭</span>
            {mode !== 'default' ? (
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={() => {
                  setMode('default');
                  setQuery('');
                }}
              >
                返回全部
              </button>
            ) : null}
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
