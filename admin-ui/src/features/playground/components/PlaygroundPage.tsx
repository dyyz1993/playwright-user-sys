import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { useCurrentUser, useRuntimeConfig } from '@/api/queries';
import { AppPage } from '@/components/shared/AppPage';
import { TooltipProvider } from '@/components/ui/tooltip';
import { absoluteUrl, cn } from '@/lib/utils';
import {
  fetchUserApiKey,
  resolvePlaygroundEndpoint,
  useCreatePlaygroundUser,
  useMyApiKey,
  useResetMyApiKeyMutation,
  useSendPlaygroundRequestMutation,
} from '../api';
import { playgroundParamsSchema } from '../schemas';
import type { EndpointFormValues, LiveIdentity, PlaygroundEndpoint, PlaygroundResponse } from '../types';
import {
  buildApiBaseUrl,
  canSendRequest,
  defaultFormValues,
  getCreatedSessionId,
  getConnectionAddress,
  liveIdentityText,
  toRequestInput,
  validateEndpointForm,
} from '../utils';
import { LiveViewerPanel } from './LiveViewerPanel';
import { PlaygroundEndpointArea } from './PlaygroundEndpointArea';
import { PlaygroundTopCards } from './PlaygroundTopCards';

const PAGE_DESCRIPTION =
  '用你自己的 API Key 调试接口；本页发出的请求都以当前登录的管理员身份计费、记日志（快速创建会话按所选身份计费）';

/** 一次请求的结果只属于发出它的那个端点 */
type RequestOutcome = { endpointId: string; response: PlaygroundResponse };

/**
 * 切到端点后把视线带过去：response = 页面滚动到响应查看器、焦点落到「响应」标题（快速创建会话用）；
 * null = 这一刻什么都不做（「打开一个浏览器」要等面板打开、左侧重新排版之后再滚，见 showResponse）
 */
type JumpTarget = 'response' | null;

/** 切到目标端点、请求体回到默认值之后要做的事 */
type PendingAction = { jump: JumpTarget; run: () => void };

/** 实时画面面板里那个会话：创建动作带过来的上下文，不从响应里读身份 */
type LiveSession = { id: string; identity: LiveIdentity };

/** 面板里点「再开一个」之后的那句提示 */
type CreateNote = 'another-running' | 'recreated';

function toSearchParams(prev: URLSearchParams, update: (next: URLSearchParams) => void) {
  const next = new URLSearchParams(prev);
  update(next);
  return next;
}

export default function PlaygroundPage() {
  // 选中的端点在地址栏 ?ep=<id> 里；不认识的值回落到默认端点
  const [searchParams, setSearchParams] = useSearchParams();
  const params = playgroundParamsSchema.parse(Object.fromEntries(searchParams));
  const endpoint = resolvePlaygroundEndpoint(params.ep);
  const sessionCreate = resolvePlaygroundEndpoint('session-create');
  const navigate = useNavigate();

  const config = useRuntimeConfig();
  const myKey = useMyApiKey();
  // 管理员用户名只用来拼「我自己（{管理员用户名}）」；地基的缓存还有效时不重发
  const me = useCurrentUser();
  const resetKey = useResetMyApiKeyMutation();
  const request = useSendPlaygroundRequestMutation();
  const createUser = useCreatePlaygroundUser();
  const { reset: resetRequest, cancel: cancelRequest } = request;
  const apiKey = myKey.data ?? null;
  const managerName = me.data?.username ?? null;

  const managerUrl = config.data?.managerUrl ?? null;
  const apiBaseUrl = buildApiBaseUrl(managerUrl, absoluteUrl(''));
  // 环境信息加载失败时四行的值都是「—」
  const envApiBaseUrl = config.data !== undefined && !config.isError ? apiBaseUrl : null;

  // 表单：切换端点时回到这个端点的默认值
  const [formEndpointId, setFormEndpointId] = useState(endpoint.id);
  const [formValues, setFormValues] = useState<EndpointFormValues>(() => defaultFormValues(endpoint));
  if (formEndpointId !== endpoint.id) {
    setFormEndpointId(endpoint.id);
    setFormValues(defaultFormValues(endpoint));
  }

  const [outcome, setOutcome] = useState<RequestOutcome | null>(null);

  // 实时画面：这个页面最近建出来的一个会话，以及面板开没开（都不进 URL）
  const [liveSession, setLiveSession] = useState<LiveSession | null>(null);
  const [livePanelOpen, setLivePanelOpen] = useState(false);
  const [liveEnded, setLiveEnded] = useState(false);
  /** 面板是「打开一个浏览器」/「再开一个」建出会话后自动打开的：打开时把焦点带进面板 */
  const [focusLivePanel, setFocusLivePanel] = useState(false);
  const pendingScrollRef = useRef(false);

  const titleRef = useRef<HTMLDivElement | null>(null);
  const responseTitleRef = useRef<HTMLHeadingElement | null>(null);
  const quickBrowserRef = useRef<HTMLButtonElement | null>(null);
  const lastEndpointRef = useRef(endpoint.id);
  const pendingActionRef = useRef<PendingAction | null>(null);
  const [actionNonce, setActionNonce] = useState(0);

  const runPendingAction = useCallback(() => {
    const action = pendingActionRef.current;
    if (!action) return;
    pendingActionRef.current = null;
    const responseTitle = responseTitleRef.current;
    if (responseTitle && action.jump === 'response') {
      responseTitle.closest('section')?.scrollIntoView?.({ block: 'start' });
      responseTitle.focus({ preventScroll: true });
    }
    action.run();
  }, []);

  // 切换端点：响应查看器回到「还没有发送请求」；上一个端点的请求还在进行，先取消它
  useEffect(() => {
    if (lastEndpointRef.current === endpoint.id) return;
    lastEndpointRef.current = endpoint.id;
    resetRequest();
    cancelRequest();
    runPendingAction();
  }, [endpoint.id, resetRequest, cancelRequest, runPendingAction]);

  // 端点没变、但同样重置了请求时要做的动作，靠这个计数触发
  useEffect(() => {
    if (actionNonce !== 0) runPendingAction();
  }, [actionNonce, runPendingAction]);

  // 离开页面时中止进行中的请求
  useEffect(() => () => cancelRequest(), [cancelRequest]);

  /**
   * 切到目标端点后做一件事。切换端点时会先取消进行中的请求，所以这件事必须排在那之后。
   * 端点变了：动作在切换生效后执行（表单跟着回到新端点的默认值）；
   * 端点没变：请求体重置为默认值、取消还在进行的请求，等这次渲染提交后再执行。
   */
  const afterSwitch = (target: PlaygroundEndpoint, jump: JumpTarget, action: () => Promise<PlaygroundResponse>) =>
    new Promise<PlaygroundResponse>((resolve, reject) => {
      pendingActionRef.current = { jump, run: () => void action().then(resolve, reject) };
      setOutcome(null);
      if (target.id === endpoint.id) {
        setFormValues(defaultFormValues(target));
        resetRequest();
        cancelRequest();
        setActionNonce((nonce) => nonce + 1);
        return;
      }
      setSearchParams((prev) => toSearchParams(prev, (next) => next.set('ep', target.id)), { replace: true });
    });

  /** 本页发请求的统一出口：结果记在发起的那个端点名下；创建会话成功时记下会话，给实时画面面板用 */
  const sendRequest = async (
    target: PlaygroundEndpoint,
    values: EndpointFormValues,
    key: string | null = apiKey,
    identity: LiveIdentity = { kind: 'me' }
  ) => {
    const result = await request.mutateAsync(toRequestInput(target, values, apiBaseUrl, key));
    if (target.id === sessionCreate.id && result.status === 201) {
      const sessionId = getCreatedSessionId(result.body);
      if (sessionId) {
        setLiveSession({ id: sessionId, identity });
        setLiveEnded(false);
      }
    }
    setOutcome({ endpointId: target.id, response: result });
    return result;
  };

  /** 把响应查看器滚进视口；focus = 同时把焦点落到「响应」标题 */
  const showResponse = (focus: boolean) => {
    const title = responseTitleRef.current;
    title?.closest('section')?.scrollIntoView?.({ block: 'start' });
    if (focus) title?.focus({ preventScroll: true });
  };

  const isPending = request.isPending;
  const validation = validateEndpointForm(endpoint, formValues);
  const response = outcome?.endpointId === endpoint.id ? outcome.response : null;
  const creatingBrowser = isPending && request.variables?.spec.id === sessionCreate.id;
  const hasLiveSession = liveSession !== null && !liveEnded;

  const handleSend = () => {
    if (!canSendRequest(endpoint, validation, apiKey, isPending)) return;
    sendRequest(endpoint, formValues).catch(() => toast.error('发送请求失败，请重试'));
  };

  /** 选中端点：地址栏 replace（不堆历史记录） */
  const selectEndpoint = (id: string) => {
    if (id === endpoint.id) return;
    setSearchParams((prev) => toSearchParams(prev, (next) => next.set('ep', id)), { replace: true });
  };

  /**
   * 「打开一个浏览器」/「再开一个」：以管理员自己的身份建一个会话；201 且读到 data.id 才打开面板，
   * 失败时错误留在响应查看器里。同一次只排得进一个动作（pendingActionRef 只有一个位置），连点不会堆出一串会话。
   */
  const createBrowserSession = async (note?: CreateNote) => {
    if (isPending) return;
    try {
      const result = await afterSwitch(sessionCreate, null, () =>
        sendRequest(sessionCreate, defaultFormValues(sessionCreate), apiKey)
      );
      if (result.status !== 201 || !getCreatedSessionId(result.body)) {
        // 没建出来、不开面板：把响应查看器滚进视口并聚焦，错误才看得见
        showResponse(true);
        return;
      }
      // 面板一开，左侧的上排两卡改成上下堆叠，这边的滚动位置会变：等重新排版后再滚到响应查看器
      pendingScrollRef.current = true;
      setFocusLivePanel(true);
      setLivePanelOpen(true);
      if (note === 'recreated') toast.info('已重新创建会话');
      else if (note === 'another-running') toast.info('上一个会话仍在运行，可以在会话管理页结束');
    } catch {
      toast.error('发送请求失败，请重试');
    }
  };

  /** 已经有这个页面建的、还没结束的会话：只是重新打开面板，不再建新的 */
  const handleOpenBrowser = () => {
    if (hasLiveSession) reopenLivePanel();
    else void createBrowserSession();
  };

  /** 重新打开面板只是把它显示出来：不建新会话，也不挪焦点 */
  const reopenLivePanel = () => {
    setFocusLivePanel(false);
    setLivePanelOpen(true);
  };

  /** 快速创建会话第一步：替别的用户建时先取这一个用户的 Key。失败弹 Toast 并返回 null，对话框留在原地 */
  const resolveSessionKey = async (identity: LiveIdentity): Promise<string | null> => {
    if (identity.kind === 'me') return apiKey;
    // 取到的 Key 只在内存里用一下：不展示、不进代码示例、不写日志
    try {
      const key = await fetchUserApiKey(identity.id);
      if (key) return key;
      toast.error('创建失败：该用户没有 API Key');
    } catch (cause) {
      toast.error(`创建失败：${toApiError(undefined, cause).message}`);
    }
    return null;
  };

  /** 第二步（对话框已经关掉）：切到创建会话的端点、请求体重置为 {}，用拿到的 Key 发请求；焦点落到响应查看器 */
  const startQuickSession = (identity: LiveIdentity, key: string) => {
    afterSwitch(sessionCreate, 'response', () =>
      sendRequest(sessionCreate, defaultFormValues(sessionCreate), key, identity)
    ).catch(() => toast.error('发送请求失败，请重试'));
  };

  /** 关闭面板只是收起，会话继续运行；焦点回到快速工具的按钮 */
  const closeLivePanel = useCallback(() => {
    setLivePanelOpen(false);
    quickBrowserRef.current?.focus();
  }, []);

  // 面板打开着：桌面（≥1280px）停靠在右侧，上排两卡上下堆叠、端点目录收窄
  const panelLayout = liveSession !== null && livePanelOpen;

  // 面板从关到开、或者「再开一个」换了会话，都会走到这里一次，等待中的滚动只做这一次
  useEffect(() => {
    if (!panelLayout || !pendingScrollRef.current) return;
    pendingScrollRef.current = false;
    showResponse(false);
  }, [panelLayout, liveSession?.id]);
  const connectionAddress = response && response.ok && !isPending ? getConnectionAddress(response.body) : null;
  const responseSessionId = response?.status === 201 ? getCreatedSessionId(response.body) : null;
  const canViewLive =
    liveSession !== null && hasLiveSession && responseSessionId !== null && liveSession.id === responseSessionId;

  return (
    <TooltipProvider>
      <div>
        {/* 实时画面面板在桌面是锚定在视口右侧的停靠栏：打开时左侧内容让出 480px + 间距；窄屏上面板是全屏层，不占位 */}
        <div className={cn('min-w-0', panelLayout && 'xl:mr-[496px]')}>
          <AppPage title="API Playground" description={PAGE_DESCRIPTION}>
            {/* 上排两卡：<1024px 上下堆叠；实时画面面板打开时也上下堆叠 */}
            <PlaygroundTopCards
              config={config}
              myKey={myKey}
              resetKey={resetKey}
              apiKey={apiKey}
              apiBaseUrl={envApiBaseUrl}
              managerUserName={managerName}
              stacked={panelLayout}
              creatingBrowser={creatingBrowser}
              requestPending={isPending && !creatingBrowser}
              hasLiveSession={hasLiveSession}
              onOpenBrowser={handleOpenBrowser}
              createUser={(payload) => createUser.mutateAsync(payload)}
              onViewUser={(userId) => navigate(`/users?user=${userId}`)}
              resolveSessionKey={resolveSessionKey}
              startSession={startQuickSession}
              browserButtonRef={quickBrowserRef}
            />

            {/* 下排：端点目录 + 端点面板；实时画面面板打开着时目录收窄 */}
            <PlaygroundEndpointArea
              endpoint={endpoint}
              formValues={formValues}
              validation={validation}
              apiBaseUrl={apiBaseUrl}
              apiKey={apiKey}
              isPending={isPending}
              response={response}
              compact={panelLayout}
              onFormValuesChange={setFormValues}
              onSend={handleSend}
              onCancel={cancelRequest}
              onSelectEndpoint={selectEndpoint}
              connectionAddress={
                connectionAddress ? { address: connectionAddress, canViewLive, onViewLive: reopenLivePanel } : null
              }
              titleRef={titleRef}
              responseTitleRef={responseTitleRef}
            />
          </AppPage>
        </div>

        {/* 实时画面面板：桌面停靠在右侧 480px，窄屏是盖满视口的全屏层；收起时不渲染、也不占位 */}
        {liveSession ? (
          <LiveViewerPanel
            key={liveSession.id}
            sessionId={liveSession.id}
            identity={liveIdentityText(liveSession.identity, managerName)}
            open={livePanelOpen}
            focusOnOpen={focusLivePanel}
            creating={creatingBrowser}
            onClose={closeLivePanel}
            onCreateAnother={() => void createBrowserSession(liveEnded ? 'recreated' : 'another-running')}
            onEndedChange={setLiveEnded}
          />
        ) : null}
      </div>
    </TooltipProvider>
  );
}
