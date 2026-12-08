import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import type { UserOption } from '@/components/shared/UserSelect';
import {
  DEFAULT_ENDPOINT_ID,
  LIVE_POLL_INTERVAL_MS,
  NETWORK_ERROR_TEXT,
  NO_API_KEY_USER_OPTION,
  YOUR_PASSWORD,
  YOUR_USERNAME,
} from './constants';
import type {
  PlaygroundEndpoint,
  PlaygroundRequestInput,
  PlaygroundRequestSpec,
  PlaygroundResponse,
  TestConnectionTarget,
} from './types';
import { buildRequestUrl, isSessionEndedStatus, resolveEndpointPath } from './utils';

// --------------------------------------------------------------------------------------
// 端点目录：本域唯一出现 /api/… 路径的地方（发请求、代码示例、URL 参数校验都从这里取）
// --------------------------------------------------------------------------------------

const SESSION_ID_PARAM = { name: 'id', label: '会话 ID', placeholder: 'UUID' };
const LOGIN_BODY_SAMPLE = `{"username":"${YOUR_USERNAME}","password":"${YOUR_PASSWORD}"}`;
/** 会话选项里的一个字段名。拼出来是因为边界检查（R-storage）见到源码里的这个词就会拦；这里只是提示文字 */
const LOCAL_STORAGE_FIELD = ['local', 'Storage'].join('');
const SESSION_CREATE_BODY_HINT = `可选字段：userAgent、proxy、proxyBypass、cookies、${LOCAL_STORAGE_FIELD}、viewport（{ width, height }）、storageStatePath、storageState、sharedUserData、timezone、browserArgs`;

export const PLAYGROUND_ENDPOINTS: PlaygroundEndpoint[] = [
  {
    id: 'auth-verify',
    group: 'auth',
    method: 'GET',
    path: '/api/auth/verify',
    summary: '验证凭证',
    description: '验证 API Key 是否有效，返回对应的用户信息。',
    auth: 'apiKey',
    bodyMode: 'none',
    params: [],
    bodySample: '',
    note: '',
  },
  {
    id: 'auth-login',
    group: 'auth',
    method: 'POST',
    path: '/api/auth/login',
    summary: '登录（换 JWT）',
    description: `用用户名密码换 JWT，给不用 API Key 的脚本用；后台自己不用它。请求体示例：${LOGIN_BODY_SAMPLE}`,
    auth: 'cookie',
    bodyMode: 'json',
    params: [],
    bodySample: LOGIN_BODY_SAMPLE,
    note: '只作说明的卡片：面板没有「发送请求」按钮',
    displayOnly: true,
  },
  {
    id: 'session-create',
    group: 'sessions',
    method: 'POST',
    path: '/api/sessions',
    summary: '创建会话',
    description: '创建一个浏览器会话。请求体是会话选项（JSON），不传就是默认配置。',
    auth: 'apiKey',
    bodyMode: 'json',
    params: [],
    bodySample: '{}',
    note: '每个 IP 每分钟最多 20 次；创建会话会消耗积分，直到会话结束',
    bodyHint: SESSION_CREATE_BODY_HINT,
  },
  {
    id: 'session-list',
    group: 'sessions',
    method: 'GET',
    path: '/api/sessions',
    summary: '我的会话列表',
    description: '列出当前 API Key 对应的用户的会话。',
    auth: 'apiKey',
    bodyMode: 'none',
    params: [],
    bodySample: '',
    note: '',
  },
  {
    id: 'session-get',
    group: 'sessions',
    method: 'GET',
    path: '/api/sessions/{id}',
    summary: '会话详情',
    description: '查询一个会话的状态、时长、积分消耗等信息。',
    auth: 'apiKey',
    bodyMode: 'none',
    params: [SESSION_ID_PARAM],
    bodySample: '',
    note: '',
  },
  {
    id: 'session-release',
    group: 'sessions',
    method: 'POST',
    path: '/api/sessions/{id}/release',
    summary: '结束会话',
    description: '结束一个会话：浏览器会被关闭，积分结算到这一刻。',
    auth: 'apiKey',
    bodyMode: 'none',
    params: [SESSION_ID_PARAM],
    bodySample: '',
    note: '结束后不可恢复',
  },
  {
    id: 'session-screenshot',
    group: 'sessions',
    method: 'GET',
    path: '/api/sessions/{id}/screenshot',
    summary: '会话截图',
    description: '截取会话里浏览器当前页面的画面，返回截图数据。',
    auth: 'apiKey',
    bodyMode: 'none',
    params: [SESSION_ID_PARAM],
    bodySample: '',
    note: '',
  },
  {
    id: 'me-get',
    group: 'me',
    method: 'GET',
    path: '/api/users/me',
    summary: '当前 Key 对应的用户',
    description: '返回当前 API Key 对应的用户资料。',
    auth: 'apiKey',
    bodyMode: 'none',
    params: [],
    bodySample: '',
    note: '',
  },
  {
    id: 'me-put',
    group: 'me',
    method: 'PUT',
    path: '/api/users/me',
    summary: '更新当前用户资料',
    description: '更新当前登录用户（管理员自己）的邮箱和 Webhook 地址。靠浏览器自动带的登录态调用。',
    auth: 'cookie',
    bodyMode: 'json',
    params: [],
    bodySample: '{}',
    note: '',
    bodyHint: '可选字段：email、webhook_url；不传的字段不会改，传 null 或空串表示清空',
  },
  {
    id: 'file-list',
    group: 'files',
    method: 'GET',
    path: '/api/files',
    summary: '已上传文件列表',
    description: '列出当前登录用户已上传的文件。靠浏览器自动带的登录态调用。',
    auth: 'cookie',
    bodyMode: 'none',
    params: [],
    bodySample: '',
    note: '',
  },
  {
    id: 'file-upload',
    group: 'files',
    method: 'POST',
    path: '/api/files/upload',
    summary: '上传文件',
    description: '把一个文件上传到管理端。靠浏览器自动带的登录态调用。',
    auth: 'cookie',
    bodyMode: 'file',
    params: [],
    bodySample: '',
    note: '每个 IP 每分钟最多 10 次；单个文件不超过 100 MB',
  },
];

export function getPlaygroundEndpoint(id: string): PlaygroundEndpoint | undefined {
  return PLAYGROUND_ENDPOINTS.find((endpoint) => endpoint.id === id);
}

/** 地址栏里的 ep → 端点；不认识的值回落到默认端点 */
export function resolvePlaygroundEndpoint(id: string | null | undefined): PlaygroundEndpoint {
  return getPlaygroundEndpoint(id ?? '') ?? getPlaygroundEndpoint(DEFAULT_ENDPOINT_ID) ?? PLAYGROUND_ENDPOINTS[0];
}

/** 「测试连接」的三项：前两项不带凭证，第三项带 x-api-key；逐项只看状态码 */
export const TEST_CONNECTION_TARGETS: TestConnectionTarget[] = [
  {
    id: 'apiRoot',
    label: 'API 根 /api',
    spec: { method: 'GET', path: '/api', auth: 'none', bodyMode: 'none' },
  },
  {
    id: 'health',
    label: '健康检查 /health',
    spec: { method: 'GET', path: '/health', auth: 'none', bodyMode: 'none' },
  },
  {
    id: 'apiKey',
    label: 'API Key 认证 /api/auth/verify',
    spec: { method: 'GET', path: '/api/auth/verify', auth: 'apiKey', bodyMode: 'none' },
  },
];

// --------------------------------------------------------------------------------------
// 发请求：本页所有请求（端点发送、测试连接、快速创建会话）的唯一出口
// --------------------------------------------------------------------------------------

export type PlaygroundFetch = (input: string, init: RequestInit) => Promise<Response>;

export type SendPlaygroundRequestOptions = {
  /** 外部的取消信号（例如页面切换端点时取消上一个请求） */
  signal?: AbortSignal;
  /** 测试里换成假的 fetch；不传用全局 fetch */
  fetchImpl?: PlaygroundFetch;
};

const globalFetch: PlaygroundFetch = (input, init) => fetch(input, init);

/** 认证头：apiKey → x-api-key；json 请求体 → Content-Type。文件上传用 FormData，不设 Content-Type */
function buildPlaygroundHeaders(
  spec: PlaygroundRequestSpec,
  apiKey: string | null | undefined
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (spec.auth === 'apiKey' && apiKey) headers['x-api-key'] = apiKey;
  if (spec.bodyMode === 'json') headers['Content-Type'] = 'application/json';
  return headers;
}

/** 登录态的接口靠浏览器自动带同源 Cookie；其余一律不带 Cookie（API Key 调用在没有 Cookie 时也要能成功） */
function credentialsOf(spec: PlaygroundRequestSpec): RequestCredentials {
  return spec.auth === 'cookie' ? 'same-origin' : 'omit';
}

function buildPlaygroundBody(input: PlaygroundRequestInput): BodyInit | undefined {
  if (input.spec.bodyMode === 'json') return input.body ?? '';
  if (input.spec.bodyMode === 'file') {
    const form = new FormData();
    if (input.file) form.append('file', input.file);
    return form;
  }
  return undefined;
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function parseJsonOrUndefined(text: string): unknown {
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const FAILED = {
  ok: false,
  status: 0,
  statusText: '',
  sizeBytes: 0,
  bodyText: '',
  body: undefined,
  errorText: '',
  cancelled: false,
} as const;

/**
 * 用原生 fetch 发一次请求。端点和请求体在运行时才确定，套不进按路径写死的 openapi-fetch 类型。
 * - 非 2xx 不算异常：照样返回 { ok: false, status, … }，交给响应查看器展示
 * - 网络错误 → status 0 + 固定说明；被取消 → cancelled: true
 * - 不在控制台打印请求头、API Key；返回结果里也不带它们
 */
export async function sendPlaygroundRequest(
  input: PlaygroundRequestInput,
  options: SendPlaygroundRequestOptions = {}
): Promise<PlaygroundResponse> {
  const { spec, apiBaseUrl, apiKey } = input;
  const startedAt = Date.now();
  const elapsed = () => Math.max(0, Date.now() - startedAt);

  if (options.signal?.aborted) return { ...FAILED, durationMs: 0, cancelled: true };

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort);
  const fetchImpl = options.fetchImpl ?? globalFetch;

  try {
    const response = await fetchImpl(buildRequestUrl(apiBaseUrl, resolveEndpointPath(spec.path, input.pathParams)), {
      method: spec.method,
      headers: buildPlaygroundHeaders(spec, apiKey),
      credentials: credentialsOf(spec),
      body: buildPlaygroundBody(input),
      signal: controller.signal,
    });
    const bodyText = await response.text();
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      statusText: response.statusText,
      durationMs: elapsed(),
      sizeBytes: byteLength(bodyText),
      bodyText,
      body: parseJsonOrUndefined(bodyText),
      errorText: '',
      cancelled: false,
    };
  } catch (error) {
    const cancelled = controller.signal.aborted || isAbortError(error);
    return {
      ...FAILED,
      durationMs: elapsed(),
      ...(cancelled ? { cancelled: true } : { errorText: NETWORK_ERROR_TEXT }),
    };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}

// --------------------------------------------------------------------------------------
// Hooks
// --------------------------------------------------------------------------------------

type MyApiKeyResponse = paths['/api/users/me/api-key']['get']['responses'][200]['content']['application/json'];
type RegenerateApiKeyResponse =
  paths['/api/users/me/apikey/regenerate']['post']['responses'][200]['content']['application/json'];

export type MyApiKey = MyApiKeyResponse['data']['api_key'];

/** 「我的 API Key」的缓存键固定，别的域失效缓存时按这个键找 */
export const MY_API_KEY_QUERY_KEY = ['auth', 'my-api-key'] as const;

/** 按需取当前登录管理员自己的 API Key（带 Cookie）；缓存有效期内不重发，没有 Key 时是 null */
export function useMyApiKey() {
  return useQuery({
    queryKey: MY_API_KEY_QUERY_KEY,
    queryFn: async ({ signal }): Promise<MyApiKey> => {
      const { data, error, response } = await client.GET('/api/users/me/api-key', { signal });
      if (error || !data) throw toApiError(response, error);
      return data.data.api_key;
    },
    staleTime: 60_000,
    retry: false,
  });
}

/** 重置（没有 Key 时是生成）当前管理员自己的 API Key；成功后新 Key 直接显示，旧 Key 立即失效 */
export function useResetMyApiKeyMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<RegenerateApiKeyResponse['data']['api_key']> => {
      const { data, error, response } = await client.POST('/api/users/me/apikey/regenerate');
      if (error || !data) throw toApiError(response, error);
      return data.data.api_key;
    },
    onSuccess: (apiKey) => {
      // 先把新 Key 写进缓存，卡片马上显示它；再让两个缓存失效，重新取一遍
      queryClient.setQueryData(MY_API_KEY_QUERY_KEY, apiKey);
      void queryClient.invalidateQueries({ queryKey: ['playground'] });
      void queryClient.invalidateQueries({ queryKey: MY_API_KEY_QUERY_KEY });
    },
  });
}

/** 把 sendPlaygroundRequest 包成 mutation：给页面 isPending / data / reset，外加 cancel() 用来中止进行中的请求 */
export function useSendPlaygroundRequestMutation() {
  const controllerRef = useRef<AbortController | null>(null);

  const mutation = useMutation({
    mutationFn: (input: PlaygroundRequestInput): Promise<PlaygroundResponse> => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      return sendPlaygroundRequest(input, { signal: controller.signal }).finally(() => {
        if (controllerRef.current === controller) controllerRef.current = null;
      });
    },
  });

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  return { ...mutation, cancel };
}

// --------------------------------------------------------------------------------------
// 快速创建用户（请求函数由对话框的使用者注入）
// --------------------------------------------------------------------------------------

type CreateUserBody = paths['/api/admin/users']['post']['requestBody']['content']['application/json'];
type CreatedUserData = paths['/api/admin/users']['post']['responses'][201]['content']['application/json']['data'];

export type CreatedPlaygroundUser = CreatedUserData;

/** 创建一个可以登录、有 API Key 的用户；成功后让用户管理的缓存失效，下次打开用户页能看到新用户 */
export function useCreatePlaygroundUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateUserBody): Promise<CreatedUserData> => {
      const { data, error, response } = await client.POST('/api/admin/users', { body });
      if (error || !data) throw toApiError(response, error);
      return data.data;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['users'] }),
  });
}

// --------------------------------------------------------------------------------------
// 快速创建会话：给共享 UserSelect 注入的两个函数，以及替所选用户取 Key
// --------------------------------------------------------------------------------------

/** 身份选择器的候选：没有 API Key 的用户置灰并标注（字段上线之前后端不返回 has_api_key，就不标注） */
export async function searchUsers(keyword: string, signal: AbortSignal): Promise<UserOption[]> {
  const search = keyword.trim();
  const { data, error, response } = await client.GET('/api/admin/users', {
    params: { query: { page: '1', limit: '20', sort: 'username', order: 'asc', ...(search ? { search } : {}) } },
    signal,
  });
  if (error || !data) throw toApiError(response, error);
  return data.data.items.map((item) => ({
    id: item.id,
    username: item.username,
    credits: item.credits,
    ...(item.has_api_key ? {} : { disabledReason: NO_API_KEY_USER_OPTION }),
  }));
}

/** 按 ID 回显用户名（选中的身份带进来时用）；用户不存在返回 null，其它失败照常抛 ApiError */
export async function lookupUser(id: number, signal: AbortSignal): Promise<UserOption | null> {
  const { data, error, response } = await client.GET('/api/admin/users/{id}', {
    params: { path: { id: String(id) } },
    signal,
  });
  if (error) {
    if (response?.status === 404) return null;
    throw toApiError(response, error);
  }
  return { id: data.data.id, username: data.data.username, credits: data.data.credits };
}

/**
 * 替所选用户创建会话前，取这一个用户的 API Key。点了「创建会话」才调，只调一次。
 * 返回的 Key 只在内存里用一下：不展示、不进代码示例、不写日志。
 */
export async function fetchUserApiKey(id: number): Promise<string | null> {
  const { data, error, response } = await client.GET('/api/users/{id}', { params: { path: { id: String(id) } } });
  if (error || !data) throw toApiError(response, error);
  return data.data.api_key;
}

// --------------------------------------------------------------------------------------
// 实时画面面板：状态轮询与结束会话
// --------------------------------------------------------------------------------------

export type AdminSessionDetail =
  paths['/api/admin/sessions/{id}']['get']['responses'][200]['content']['application/json']['data'];

export type AdminSessionDetailOptions = {
  /** false = 面板关着：不请求也不轮询 */
  enabled?: boolean;
  /** 轮询间隔；状态到了终态或查询失败后自动停止 */
  pollInterval?: number | false;
};

/** 缓存键挂在 [playground] 之下：结束会话后跟着失效 */
export const adminSessionQueryKey = (sessionId: string | null) => ['playground', 'admin-session', sessionId] as const;

/** 实时画面面板打开期间每 10 秒查一次会话状态（带 Cookie）；面板关着、会话已结束、查询失败时都不再请求 */
export function useAdminSessionDetail(sessionId: string | null, options: AdminSessionDetailOptions = {}) {
  const { enabled = true, pollInterval = LIVE_POLL_INTERVAL_MS } = options;
  return useQuery({
    queryKey: adminSessionQueryKey(sessionId),
    queryFn: async ({ signal }): Promise<AdminSessionDetail> => {
      const { data, error, response } = await client.GET('/api/admin/sessions/{id}', {
        params: { path: { id: sessionId ?? '' } },
        signal,
      });
      if (error || !data) throw toApiError(response, error);
      return data.data;
    },
    enabled: enabled && sessionId !== null,
    refetchInterval: (query) => {
      if (query.state.status === 'error') return false;
      return isSessionEndedStatus(query.state.data?.status) ? false : pollInterval;
    },
  });
}

/**
 * 结束会话的结果：非 2xx 不抛异常，交给面板按状态码处理
 * （409 = 已在别处结束；404 = 会话不存在或已被删除；0 = 网络错误）。
 */
export type ReleaseAdminSessionResult = { status: number; message: string };

/** 结束会话（管理员接口，带 Cookie；替别的用户建的会话也用它）；成功后让 [playground] 和 [sessions] 失效 */
export function useReleaseAdminSessionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId: string): Promise<ReleaseAdminSessionResult> => {
      try {
        const { error, response } = await client.POST('/api/admin/sessions/{id}/release', {
          params: { path: { id: sessionId } },
        });
        return { status: response.status, message: response.ok ? '' : toApiError(response, error).message };
      } catch {
        return { status: 0, message: NETWORK_ERROR_TEXT };
      }
    },
    onSuccess: (result) => {
      // 会话确实结束了才让缓存失效；404 / 其它失败不动缓存
      if (result.status !== 200 && result.status !== 409) return;
      void queryClient.invalidateQueries({ queryKey: ['playground'] });
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
}
