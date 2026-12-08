import { Globe, LoaderCircle, MonitorPlay, UserPlus } from 'lucide-react';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import type { UserOption } from '@/components/shared/UserSelect';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { lookupUser, searchUsers } from '../api';
import type { CreatedPlaygroundUser } from '../api';
import { NO_API_KEY_HINT } from '../constants';
import { playgroundParamsSchema } from '../schemas';
import type { LiveIdentity, QuickCreateUserPayload, SessionIdentity } from '../types';
import { isPlaygroundPath } from '../utils';
import { HintButton } from './HintButton';
import { QuickCreateSessionDialog } from './QuickCreateSessionDialog';
import { QuickCreateUserDialog } from './QuickCreateUserDialog';

export type QuickToolButtonsProps = {
  hasApiKey: boolean;
  /** 正在创建浏览器会话（「打开一个浏览器」、快速创建会话、面板里的「再开一个」都算） */
  creatingBrowser: boolean;
  /** 有别的请求正在进行（一次只有一个请求）：先不能再建会话 */
  requestPending: boolean;
  /** 本页已经建出一个还没结束的会话：按钮变成「查看实时画面」，不再发创建请求 */
  hasLiveSession: boolean;
  /** 当前登录的管理员用户名：快速创建会话的身份默认项是「我自己（{用户名}）」 */
  managerUserName: string | null;
  onOpenBrowser: () => void;
  /** 快速创建用户的请求：本域 api.ts 的 mutation 经属性注入 */
  createUser: (payload: QuickCreateUserPayload) => Promise<CreatedPlaygroundUser>;
  /** 创建成功后结果态点「查看用户」 */
  onViewUser: (userId: number) => void;
  /**
   * 快速创建会话的第一步：替别的用户建时页面先取这一个用户的 Key。
   * 失败时页面弹 Toast 并返回 null，对话框留在原地。
   */
  resolveSessionKey: (identity: LiveIdentity) => Promise<string | null>;
  /** 第二步（对话框已经关掉之后）：页面切到创建会话的端点并发请求 */
  startSession: (identity: LiveIdentity, key: string) => void;
  /** 「打开一个浏览器 / 查看实时画面」按钮：实时画面面板关闭后把焦点还给它 */
  browserButtonRef: RefObject<HTMLButtonElement | null>;
};

function toSearchParams(prev: URLSearchParams, update: (next: URLSearchParams) => void) {
  const next = new URLSearchParams(prev);
  update(next);
  return next;
}

/**
 * 快速工具的三个按钮：「打开一个浏览器」是主按钮。
 * 两个对话框（快速创建用户、快速创建会话）和地址栏里的 ?user= 也归这里管：开没开、选了谁都是局部状态，不进 URL。
 */
export function QuickToolButtons({
  hasApiKey,
  creatingBrowser,
  requestPending,
  hasLiveSession,
  managerUserName,
  onOpenBrowser,
  createUser,
  onViewUser,
  resolveSessionKey,
  startSession,
  browserButtonRef,
}: QuickToolButtonsProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { pathname } = useLocation();

  // 快速创建用户
  const [userDialogOpen, setUserDialogOpen] = useState(false);
  const userButtonRef = useRef<HTMLButtonElement | null>(null);

  // 快速创建会话
  const [sessionDialogOpen, setSessionDialogOpen] = useState(false);
  const [identity, setIdentity] = useState<SessionIdentity>('me');
  // 正在取 Key（取到之后请求由页面发，那时对话框已经关了）
  const [creatingSession, setCreatingSession] = useState(false);
  // 身份选择器里出现过的用户名：对话框正文的「用户 U」要用（UserSelect 的缓存不对外暴露）
  const [userNames, setUserNames] = useState<Record<number, string>>({});
  const sessionButtonRef = useRef<HTMLButtonElement | null>(null);
  const skipReturnFocusRef = useRef(false);
  const selectedUserId = typeof identity === 'number' ? identity : null;

  const rememberUserNames = useCallback((users: UserOption[]) => {
    setUserNames((prev) => {
      const next = { ...prev };
      for (const user of users) next[user.id] = user.username;
      return users.some((user) => prev[user.id] !== user.username) ? next : prev;
    });
    return users;
  }, []);

  const handleSearchUsers = useCallback(
    async (keyword: string, signal: AbortSignal) => rememberUserNames(await searchUsers(keyword, signal)),
    [rememberUserNames]
  );

  // 回显必须返回这一个用户本身（null = 用户不存在）；UserSelect 把它记进缓存后才不再重发
  const handleLookupUser = useCallback(
    async (id: number, signal: AbortSignal) => {
      const user = await lookupUser(id, signal);
      if (user) rememberUserNames([user]);
      return user;
    },
    [rememberUserNames]
  );

  // 带地址栏里的 user 打开（用户页那一行的「在 API Playground 中使用」）：自动打开「快速创建会话」
  // 并预选该用户，然后把它从地址栏删掉（replace），刷新页面不再自动打开
  const preselectedUserId = playgroundParamsSchema.parse(Object.fromEntries(searchParams)).user;
  useEffect(() => {
    // 只在本页自己的地址上消费：跳去别的页面时地址栏里也可能带着 ?user=，那不归这里管
    if (!isPlaygroundPath(pathname) || !searchParams.has('user')) return;
    if (preselectedUserId !== undefined) {
      setIdentity(preselectedUserId);
      setSessionDialogOpen(true);
    }
    setSearchParams((prev) => toSearchParams(prev, (next) => next.delete('user')), { replace: true });
  }, [pathname, searchParams, preselectedUserId, setSearchParams]);

  const handleConfirmSession = async () => {
    if (creatingSession) return;
    const user: LiveIdentity =
      selectedUserId === null
        ? { kind: 'me' }
        : { kind: 'user', id: selectedUserId, username: userNames[selectedUserId] ?? `#${selectedUserId}` };
    setCreatingSession(true);
    let key: string | null = null;
    try {
      key = await resolveSessionKey(user);
    } finally {
      setCreatingSession(false);
    }
    // 没拿到 Key：页面已经提示过，对话框留在原地
    if (key === null) return;
    // Key 到手：先关对话框（不回焦，焦点由页面落到响应查看器），同一次渲染里页面切端点、发请求
    skipReturnFocusRef.current = true;
    setSessionDialogOpen(false);
    startSession(user, key);
  };

  const browserLabel = creatingBrowser ? '创建中…' : hasLiveSession ? '查看实时画面' : '打开一个浏览器';

  return (
    <Card data-testid="playground-quick-tools" className="gap-4 py-5">
      <CardHeader>
        <h2 className="text-base font-semibold text-foreground">快速工具</h2>
      </CardHeader>
      {/* 按卡片自己的宽度决定排几列：窄的时候一个一行，够宽时三个并排 */}
      <CardContent className="@container">
        <div className="grid gap-2 @lg:grid-cols-3">
          <HintButton
            ref={browserButtonRef}
            className="w-full"
            data-testid="playground-quick-browser"
            disabled={!hasApiKey || creatingBrowser || requestPending}
            disabledHint={hasApiKey ? undefined : NO_API_KEY_HINT}
            onClick={onOpenBrowser}
          >
            {creatingBrowser ? <LoaderCircle aria-hidden className="animate-spin" /> : <Globe aria-hidden />}
            {browserLabel}
          </HintButton>
          <Button
            ref={userButtonRef}
            type="button"
            variant="outline"
            className="w-full"
            data-testid="playground-quick-user"
            onClick={() => setUserDialogOpen(true)}
          >
            <UserPlus aria-hidden />
            快速创建用户
          </Button>
          <HintButton
            ref={sessionButtonRef}
            variant="outline"
            className="w-full"
            data-testid="playground-quick-session"
            disabled={!hasApiKey}
            disabledHint={hasApiKey ? undefined : NO_API_KEY_HINT}
            onClick={() => {
              setIdentity('me');
              setSessionDialogOpen(true);
            }}
          >
            <MonitorPlay aria-hidden />
            快速创建会话
          </HintButton>
        </div>
      </CardContent>

      <QuickCreateUserDialog
        open={userDialogOpen}
        onOpenChange={setUserDialogOpen}
        onSubmit={createUser}
        onViewUser={onViewUser}
        returnFocusRef={userButtonRef}
      />
      <QuickCreateSessionDialog
        open={sessionDialogOpen}
        onOpenChange={setSessionDialogOpen}
        identity={identity}
        onIdentityChange={setIdentity}
        managerUserName={managerUserName}
        hasApiKey={hasApiKey}
        selectedUserName={selectedUserId === null ? null : (userNames[selectedUserId] ?? null)}
        isPending={creatingSession}
        onConfirm={() => void handleConfirmSession()}
        onSearch={handleSearchUsers}
        onLookup={handleLookupUser}
        returnFocusRef={sessionButtonRef}
        skipReturnFocusRef={skipReturnFocusRef}
      />
    </Card>
  );
}
