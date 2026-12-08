import { useQueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { maskApiKey } from '@/lib/format';
import { viewerUrl } from '@/lib/viewer';
import { renderWithApp } from '@/test/render';
import PlaygroundPage from '../components/PlaygroundPage';

vi.mock('@/api/client', () => ({
  client: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

const mockedGet = vi.mocked(client.GET);
const mockedPost = vi.mocked(client.POST);

const API_KEY = 'sk-1234567890abcdef';
const ADMIN_NAME = 'admin';
const ORIGIN = window.location.origin;
const RATE_LIMIT_NOTE = '限流：全局 100 次/分钟；创建会话 20 次/分钟；文件上传 10 次/分钟';

function LocationEcho() {
  const location = useLocation();
  return <div data-testid="location-echo">{`${location.pathname}${location.search}`}</div>;
}

function okResponse(status: number, body: unknown) {
  return { data: body, error: undefined, response: new Response(null, { status }) };
}

/** 后端返回的 { success: false, error } */
function apiError(status: number, error: string) {
  return { data: undefined, error: { success: false, error }, response: new Response(null, { status }) };
}

/** 当前登录的管理员 */
function meUser() {
  return {
    id: 1,
    username: ADMIN_NAME,
    email: null,
    role: 'admin',
    status: 'active',
    credits: 100,
    created_at: '2026-11-01T00:00:00.000Z',
  };
}

/** GET /api/config 的正常返回 */
function configData(managerUrl: string | null) {
  return {
    success: true,
    data: {
      managerUrl,
      grpcPort: 50051,
      proxyPort: 8081,
      demo: { enabled: false, idleTimeoutSeconds: 0 },
      limits: { maxUploadBytes: 1, maxRechargeAmount: 1, maxBatchUsers: 1, maxSessionBatch: 1 },
    },
  };
}

/** GET /api/config 与 GET /api/users/me/api-key 按路径分发 */
function mockApi(options: { apiKey?: string | null; managerUrl?: string | null; configError?: string } = {}) {
  const { apiKey = API_KEY, managerUrl = 'api.example.com:3000', configError } = options;
  mockedGet.mockImplementation(((path: string) => {
    if (path === '/api/config') {
      if (configError) {
        return Promise.resolve({
          data: undefined,
          error: { success: false, error: configError },
          response: new Response(null, { status: 500 }),
        });
      }
      return Promise.resolve(okResponse(200, configData(managerUrl)));
    }
    if (path === '/api/users/me/api-key') {
      return Promise.resolve(okResponse(200, { success: true, data: { api_key: apiKey } }));
    }
    if (path === '/api/auth/me') {
      return Promise.resolve(okResponse(200, { success: true, data: { user: meUser() } }));
    }
    return Promise.reject(new Error(`测试里没有 mock 这个接口：${path}`));
  }) as never);
}

function renderPage(route = '/playground') {
  return renderWithApp(
    <>
      <LocationEcho />
      <PlaygroundPage />
    </>,
    { route }
  );
}

function endpointItem(id: string) {
  const item = screen
    .getAllByTestId('playground-endpoint-item')
    .find((el) => el.getAttribute('data-endpoint-id') === id);
  if (!item) throw new Error(`列表里没有端点 ${id}`);
  return item;
}

/** 等环境信息和 API Key 都取回：「测试连接」要两样都就绪才可用，正好当判据 */
async function waitForReady() {
  await waitFor(() => expect(screen.getByTestId('playground-test-connection')).toBeEnabled());
  expect(screen.getByTestId('playground-key-value')).toHaveTextContent(maskApiKey(API_KEY));
}

beforeAll(() => {
  // jsdom 没有 ResizeObserver，Radix ScrollArea 需要它
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PlaygroundPage', () => {
  it('默认选中「验证凭证」：环境信息 4 行、API Key 掩码、端点目录、响应空态都渲染出来', async () => {
    mockApi();
    renderPage();

    expect(screen.getByRole('heading', { level: 1, name: 'API Playground' })).toBeInTheDocument();
    await waitForReady();

    const rows = screen.getAllByTestId('playground-env-row');
    expect(rows.map((row) => row.getAttribute('data-kind'))).toEqual([
      'api-base-url',
      'ws-url',
      'grpc-port',
      'proxy-port',
    ]);
    expect(rows[0]).toHaveTextContent(`${window.location.protocol}//api.example.com:3000`);
    expect(rows[1]).toHaveTextContent(
      `${window.location.protocol.replace('http', 'ws')}//api.example.com:3000/ws/connect`
    );
    expect(rows[2]).toHaveTextContent('50051');
    expect(rows[3]).toHaveTextContent('8081');
    expect(screen.getByLabelText('复制 WS 连接地址')).toBeInTheDocument();
    expect(screen.queryByText('未配置对外地址，按当前访问地址显示')).toBeNull();

    expect(screen.getByTestId('playground-key-value')).toHaveTextContent(maskApiKey(API_KEY));
    expect(screen.getByTestId('playground-key-value')).not.toHaveTextContent(API_KEY);

    expect(screen.getAllByTestId('playground-endpoint-group').map((el) => el.getAttribute('data-group'))).toEqual([
      'auth',
      'sessions',
      'me',
      'files',
    ]);
    expect(screen.getAllByTestId('playground-endpoint-item')).toHaveLength(11);
    expect(endpointItem('auth-verify')).toHaveAttribute('aria-current', 'true');

    const panel = screen.getByTestId('playground-endpoint-panel');
    expect(within(panel).getByRole('heading', { name: '验证凭证' })).toBeInTheDocument();
    expect(panel).toHaveTextContent('这个接口不需要参数');
    expect(panel).toHaveTextContent(RATE_LIMIT_NOTE);
    expect(screen.getByTestId('playground-code')).toHaveTextContent(
      `curl -X GET '${ORIGIN.replace(/\/\/.*/, '//api.example.com:3000')}/api/auth/verify'`
    );
    expect(screen.getByTestId('playground-response')).toHaveTextContent('还没有发送请求');
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/playground');
  });

  it('managerUrl 为空时按当前访问地址显示，并给出说明', async () => {
    mockApi({ managerUrl: null });
    renderPage();
    await waitForReady();

    expect(screen.getAllByTestId('playground-env-row')[0]).toHaveTextContent(ORIGIN);
    expect(screen.getAllByTestId('playground-env-row')[1]).toHaveTextContent(
      `${ORIGIN.replace(/^http/, 'ws')}/ws/connect`
    );
    expect(screen.getByText('未配置对外地址，按当前访问地址显示')).toBeInTheDocument();
  });

  it('环境信息加载失败：四行显示「—」，卡片底部提示并可重试', async () => {
    mockApi({ configError: '配置读取失败' });
    renderPage();
    await waitFor(() => expect(screen.getByText('环境信息加载失败')).toBeInTheDocument());

    const rows = screen.getAllByTestId('playground-env-row');
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(within(row).getByText('—')).toBeInTheDocument();
    expect(screen.getByTestId('error-retry')).toBeInTheDocument();
  });

  it('点端点浏览器里的一项：地址栏变成 ?ep=<id>，右栏整体切换', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await waitForReady();

    await user.click(endpointItem('session-get'));

    expect(screen.getByTestId('location-echo')).toHaveTextContent('/playground?ep=session-get');
    expect(screen.getByTestId('playground-endpoint-panel')).toHaveTextContent('会话详情');
    expect(endpointItem('session-get')).toHaveAttribute('aria-current', 'true');
    expect(endpointItem('auth-verify')).not.toHaveAttribute('aria-current');
    expect(screen.getAllByTestId('playground-path-param')).toHaveLength(1);
    expect(screen.getByTestId('playground-path-param')).toHaveAttribute('data-param-name', 'id');
  });

  it('不认识的 ep 回落到默认端点', async () => {
    mockApi();
    renderPage('/playground?ep=no-such-endpoint');
    await waitForReady();

    expect(screen.getByTestId('playground-endpoint-panel')).toHaveTextContent('验证凭证');
    expect(endpointItem('auth-verify')).toHaveAttribute('aria-current', 'true');
  });

  it('路径参数留空时不能发送；填好点「发送请求」后用 API Key 发出去，响应查看器显示结果', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (_input: string, _init: RequestInit) => {
      return new Response(JSON.stringify({ success: true, data: { id: 'abc' } }), { status: 200, statusText: 'OK' });
    });
    vi.stubGlobal('fetch', fetchMock);
    mockApi();
    renderPage('/playground?ep=session-get');
    await waitForReady();

    const sendButton = screen.getByTestId('playground-send');
    expect(sendButton).toBeDisabled();
    await user.type(screen.getByTestId('playground-path-param'), 'a b');
    expect(screen.queryByText('请填写会话 ID')).toBeNull();
    await waitFor(() => expect(sendButton).toBeEnabled());

    await user.click(sendButton);

    await waitFor(() => expect(screen.getByTestId('playground-response-status')).toHaveTextContent('200 OK'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${ORIGIN.replace(/\/\/.*/, '//api.example.com:3000')}/api/sessions/a%20b`);
    expect(init).toEqual(
      expect.objectContaining({
        method: 'GET',
        headers: { 'x-api-key': API_KEY },
        credentials: 'omit',
      })
    );
    expect(screen.getByTestId('playground-response-body')).toHaveTextContent('"id": "abc"');
    vi.unstubAllGlobals();
  });

  it('切换端点：响应查看器回到空态，表单回到新端点的默认值', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"success":true}', { status: 200 }))
    );
    mockApi();
    renderPage('/playground?ep=session-get');
    await waitForReady();

    await user.type(screen.getByTestId('playground-path-param'), 'abc');
    await user.click(screen.getByTestId('playground-send'));
    await waitFor(() => expect(screen.getByTestId('playground-response-status')).toBeInTheDocument());

    await user.click(endpointItem('session-create'));

    expect(screen.getByTestId('location-echo')).toHaveTextContent('/playground?ep=session-create');
    expect(screen.getByTestId('playground-response')).toHaveTextContent('还没有发送请求');
    expect(screen.getByTestId('playground-json-body')).toHaveValue('{}');
    expect(screen.getByTestId('playground-send')).toBeEnabled();
    vi.unstubAllGlobals();
  });

  it('请求体不是合法的 JSON 时提示并禁止发送', async () => {
    mockApi();
    renderPage('/playground?ep=session-create');
    await waitForReady();

    // userEvent 会把 { 当成按键描述符，所以直接改文本框的值
    fireEvent.change(screen.getByTestId('playground-json-body'), { target: { value: '{"a":' } });

    expect(screen.getByText('请求体不是合法的 JSON')).toBeInTheDocument();
    expect(screen.getByTestId('playground-send')).toBeDisabled();
  });

  it('还没有 API Key：Key 卡显示「生成 API Key」，需要 Key 的端点没有发送按钮，测试连接禁用', async () => {
    mockApi({ apiKey: null });
    renderPage();
    await screen.findByTestId('playground-key-generate');

    expect(screen.getByText('还没有 API Key')).toBeInTheDocument();
    expect(screen.queryByTestId('playground-send')).toBeNull();
    expect(screen.getByTestId('playground-endpoint-panel')).toHaveTextContent('请先生成 API Key');
    expect(screen.getByTestId('playground-test-connection')).toBeDisabled();
    expect(screen.getByTestId('playground-quick-session')).toBeDisabled();
    expect(screen.queryByTestId('playground-copy-api-key')).toBeNull();
  });

  it('登录端点只作说明：没有「发送请求」，示例里是占位符', async () => {
    mockApi();
    renderPage('/playground?ep=auth-login');
    await waitForReady();

    const panel = screen.getByTestId('playground-endpoint-panel');
    expect(panel).toHaveTextContent('登录（换 JWT）');
    expect(screen.queryByTestId('playground-send')).toBeNull();
    expect(screen.getByTestId('playground-code')).toHaveTextContent(
      '-d \'{"username":"YOUR_USERNAME","password":"YOUR_PASSWORD"}\''
    );
  });
});

// ------------------------------------------------------------------------------------
// 第二阶段：快速工具（快速创建用户 / 快速创建会话 / 打开一个浏览器）与实时画面面板
// ------------------------------------------------------------------------------------

/** API Base URL（mockApi 的 managerUrl 配上当前页面的协议） */
const BASE = ORIGIN.replace(/\/\/.*/, '//api.example.com:3000');
const ADMIN_LABEL = '我自己（admin）';
const USER_ID = 7;
const USER_NAME = 'zhangwei';
/** U 的 Key：全程不能出现在页面 HTML 里 */
const USER_KEY = 'uk_zhangwei_7f3a9c';
const CREATED_KEY = 'pk_created_0000000042';
const SESSION_ID = '6d1f4b8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const SESSION_SHORT_ID = '6d1f4b8e…';
const DIRECT_URL = 'wss://api.example.com:3000/ws/connect/6d1f4b8e';
const BROWSER_WS_URL = 'ws://browser.example.test:9222/devtools/browser/abc';
/** 创建会话的响应里只有两处会被页面读到：连接地址和会话 ID */
const CREATED_SESSION = {
  id: SESSION_ID,
  directUrl: DIRECT_URL,
  browserWSEndpoint: BROWSER_WS_URL,
  userId: USER_ID,
  status: 'connected',
  unrelated: '页面不读的字段',
};

/** 跨 client.GET / client.POST / fetch 的调用顺序 */
const callLog: string[] = [];

type GetInit = { params?: { path?: Record<string, string>; query?: Record<string, string | undefined> } };
type PostInit = { body?: Record<string, unknown>; params?: { path?: Record<string, string> } };

/** openapi-fetch 调 client 时传的是路径模板，真正的 ID 在 params.path 里 */
const USER_LOOKUP_PATH = '/api/admin/users/{id}';
const USER_KEY_PATH = '/api/users/{id}';
const SESSION_DETAIL_PATH = '/api/admin/sessions/{id}';
const SESSION_RELEASE_PATH = '/api/admin/sessions/{id}/release';

function pathId(init?: GetInit): string {
  return init?.params?.path?.id ?? '';
}

function idParams(id: number | string) {
  return expect.objectContaining({ params: { path: { id: String(id) } } });
}

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: USER_ID,
    username: USER_NAME,
    email: null,
    role: 'user',
    status: 'active',
    credits: 30,
    created_at: '2026-12-01T00:00:00.000Z',
    has_api_key: true,
    ...overrides,
  };
}

function userDetail() {
  return userRow({ webhook_url: null, has_api_key: undefined });
}

/** GET /api/admin/sessions/{id} 的返回；默认是进行中的会话 */
function sessionDetail(id: string, status = 'connected') {
  const now = new Date().toISOString();
  return {
    id,
    user_id: 1,
    machine_id: null,
    port: null,
    options: null,
    status,
    start_time: now,
    end_time: null,
    duration: 0,
    credits_used: 0,
    created_at: now,
    username: ADMIN_NAME,
    machine_name: null,
    machine_ip: null,
    machine_proxy_port: null,
    last_activity: null,
    error_message: null,
    screenshot_url: null,
    updated_at: now,
  };
}

/** 第二阶段的假接口（client.GET）：配置、我的 Key、当前用户、单个用户、取 Key、会话状态；overrides 里的同名路径模板优先 */
/** 我的 Key 可以给一个函数：重置 Key 之后接口要返回新值 */
type ApiKeySource = string | null | (() => string | null);

function mockApi2(
  options: { apiKey?: ApiKeySource; managerUrl?: string | null } = {},
  overrides: Record<string, (init?: GetInit) => unknown> = {}
) {
  const { apiKey = API_KEY, managerUrl = 'api.example.com:3000' } = options;
  const currentApiKey = () => (typeof apiKey === 'function' ? apiKey() : apiKey);
  mockedGet.mockImplementation(((path: string, init?: GetInit) => {
    callLog.push(`GET ${path}`);
    const override = overrides[path];
    if (override) return Promise.resolve(override(init));
    switch (path) {
      case '/api/config':
        return Promise.resolve(okResponse(200, configData(managerUrl)));
      case '/api/users/me/api-key':
        return Promise.resolve(okResponse(200, { success: true, data: { api_key: currentApiKey() } }));
      case '/api/auth/me':
        return Promise.resolve(okResponse(200, { success: true, data: { user: meUser() } }));
      case USER_LOOKUP_PATH:
        return Promise.resolve(okResponse(200, { success: true, data: userDetail() }));
      case USER_KEY_PATH:
        return Promise.resolve(okResponse(200, { success: true, data: { ...userDetail(), api_key: USER_KEY } }));
      case '/api/admin/users':
        return Promise.resolve(
          okResponse(200, {
            success: true,
            data: {
              items: [userRow(), userRow({ id: 8, username: 'li_nokey', credits: 5, has_api_key: false })],
              total: 2,
              page: 1,
              limit: 20,
              totalPages: 1,
            },
          })
        );
      case SESSION_DETAIL_PATH:
        return Promise.resolve(okResponse(200, { success: true, data: sessionDetail(pathId(init)) }));
      default:
        return Promise.reject(new Error(`测试里没有 mock 这个接口：${path}`));
    }
  }) as never);
}

/** 第二阶段的假接口（client.POST）：默认是「创建用户 201」「结束会话 200」；overrides 里的同名路径优先 */
function mockPost(overrides: Record<string, (init?: PostInit) => unknown> = {}) {
  mockedPost.mockImplementation(((path: string, init?: PostInit) => {
    callLog.push(`POST ${path}`);
    const override = overrides[path];
    if (override) return Promise.resolve(override(init));
    if (path === '/api/admin/users') {
      const body = init?.body;
      return Promise.resolve(
        okResponse(201, {
          success: true,
          message: '创建成功',
          data: {
            id: 42,
            username: body?.username,
            email: null,
            role: body?.role,
            status: 'active',
            credits: body?.credits,
            api_key: CREATED_KEY,
          },
        })
      );
    }
    if (path === SESSION_RELEASE_PATH) {
      return Promise.resolve(
        okResponse(200, { success: true, data: { id: '', status: 'completed', end_time: new Date().toISOString() } })
      );
    }
    return Promise.reject(new Error(`测试里没有 mock 这个接口：${path}`));
  }) as never);
}

type FetchRoute = { method: string; url: string | RegExp; respond: () => Response };

function jsonResponse(status: number, statusText: string, body: unknown) {
  return new Response(JSON.stringify(body), { status, statusText });
}

function created(data: Record<string, unknown>) {
  return jsonResponse(201, 'Created', { success: true, data });
}

/** 原生 fetch 的假实现：按方法和地址分发，没匹配上的返回 200 */
function stubFetch(routes: FetchRoute[] = []) {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    callLog.push(`${method} ${url.replace(BASE, '')}`);
    const route = routes.find(
      (item) => item.method === method && (typeof item.url === 'string' ? url.endsWith(item.url) : item.url.test(url))
    );
    return route ? route.respond() : jsonResponse(200, 'OK', { success: true });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function stubClipboard() {
  const writeText = vi.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  return writeText;
}

/** 点「打开一个浏览器」，等实时画面面板出现 */
async function openBrowserPanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('playground-quick-browser'));
  return screen.findByTestId('playground-live-panel');
}

/** 「打开一个浏览器」发出的那一次创建请求 */
function sessionCreateInit(fetchMock: ReturnType<typeof stubFetch>, index = 0) {
  const [url, init] = fetchMock.mock.calls[index];
  expect(url).toBe(`${BASE}/api/sessions`);
  return init;
}

describe('PlaygroundPage：快速工具与实时画面', () => {
  beforeEach(() => {
    mockedGet.mockReset();
    mockedPost.mockReset();
    callLog.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('首屏先出骨架（环境信息 4 行 + Key 行），数据到了骨架消失（AC-playground-01）', async () => {
    let resolveConfig: (value: unknown) => void = () => {};
    let resolveKey: (value: unknown) => void = () => {};
    mockedGet.mockImplementation(((path: string) => {
      if (path === '/api/config') {
        return new Promise((resolve) => {
          resolveConfig = resolve;
        });
      }
      if (path === '/api/users/me/api-key') {
        return new Promise((resolve) => {
          resolveKey = resolve;
        });
      }
      return Promise.resolve(okResponse(200, { success: true, data: { user: meUser() } }));
    }) as never);

    renderPage();

    expect(screen.getAllByTestId('playground-env-row')).toHaveLength(4);
    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThanOrEqual(5);
    expect(screen.getByTestId('playground-test-connection')).toBeDisabled();

    resolveConfig(okResponse(200, configData('api.example.com:3000')));
    resolveKey(okResponse(200, { success: true, data: { api_key: API_KEY } }));

    await waitForReady();
    expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  it('API Key 加载失败：卡片提示并可重试，重试后显示掩码；环境信息不受影响', async () => {
    let failing = true;
    mockedGet.mockImplementation(((path: string) => {
      if (path === '/api/users/me/api-key') {
        return Promise.resolve(
          failing ? apiError(500, '服务器开小差') : okResponse(200, { success: true, data: { api_key: API_KEY } })
        );
      }
      if (path === '/api/config') return Promise.resolve(okResponse(200, configData('api.example.com:3000')));
      return Promise.resolve(okResponse(200, { success: true, data: { user: meUser() } }));
    }) as never);

    renderPage();

    expect(await screen.findByText('API Key 加载失败')).toBeInTheDocument();
    expect(screen.getAllByTestId('playground-env-row')[0]).toHaveTextContent(
      `${window.location.protocol}//api.example.com:3000`
    );
    expect(screen.queryByText('还没有 API Key')).toBeNull();

    failing = false;
    fireEvent.click(screen.getByTestId('error-retry'));

    await waitFor(() => expect(screen.getByTestId('playground-key-value')).toHaveTextContent(maskApiKey(API_KEY)));
  });

  describe('快速创建用户（AC-playground-34～39、56）', () => {
    it('打开对话框：焦点在用户名、邮箱为空、预填 16 位合规密码；创建后结果态显示初始密码和 API Key，关闭后焦点回到按钮（AC-34、35、38）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      renderPage();
      await waitForReady();

      await user.click(screen.getByTestId('playground-quick-user'));

      expect(screen.getByTestId('quick-create-user-dialog')).toBeInTheDocument();
      const usernameInput = screen.getByTestId('quick-create-username');
      expect(usernameInput).toHaveFocus();
      expect(usernameInput).toHaveValue('');
      expect(screen.getByTestId('quick-create-email')).toHaveValue('');
      expect(screen.getByTestId('quick-create-credits')).toHaveValue('0');
      const passwordInput = screen.getByTestId('quick-create-password') as HTMLInputElement;
      const password = passwordInput.value;
      expect(password).toHaveLength(16);
      // 同时含小写、大写、数字
      expect(password).toMatch(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).*$/);

      await user.type(usernameInput, 'test_alice');
      await user.click(screen.getByTestId('quick-create-submit'));

      expect(await screen.findByTestId('quick-create-result')).toBeInTheDocument();
      // 请求体恰好是这四个字段：没有 email，credits 是数字
      expect(mockedPost).toHaveBeenCalledWith('/api/admin/users', {
        body: { username: 'test_alice', password, role: 'user', credits: 0 },
      });
      expect(screen.getByRole('heading', { name: '用户「test_alice」创建成功' })).toBeInTheDocument();
      expect(screen.getByTestId('quick-create-result-password')).toHaveTextContent(password);
      expect(screen.getByTestId('quick-create-result-key')).toHaveTextContent(CREATED_KEY);
      expect(toast.success).toHaveBeenCalledWith('用户「test_alice」已创建');

      await user.click(screen.getByTestId('quick-create-result-close'));
      await waitFor(() => expect(screen.queryByTestId('quick-create-user-dialog')).not.toBeInTheDocument());
      expect(screen.getByTestId('playground-quick-user')).toHaveFocus();

      // 再打开是一个新的空表单，密码是新的随机值
      await user.click(screen.getByTestId('playground-quick-user'));
      expect(screen.getByTestId('quick-create-username')).toHaveValue('');
      expect((screen.getByTestId('quick-create-password') as HTMLInputElement).value).not.toBe(password);
    });

    it('用户名已存在（409）：Toast 用后端文案，对话框留在表单态、输入不丢（AC-36）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost({ '/api/admin/users': () => apiError(409, '用户名已存在') });
      renderPage();
      await waitForReady();
      await user.click(screen.getByTestId('playground-quick-user'));
      await user.type(screen.getByTestId('quick-create-username'), 'admin');
      await user.click(screen.getByTestId('quick-create-submit'));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('用户名已存在'));

      expect(screen.getByTestId('quick-create-user-dialog')).toBeInTheDocument();
      expect(screen.queryByTestId('quick-create-result')).toBeNull();
      expect(screen.getByTestId('quick-create-username')).toHaveValue('admin');
    });

    it('空密码：密码框下方红字、焦点移过去；邮箱不合法：邮箱框下方红字；都不发请求（AC-37）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      renderPage();
      await waitForReady();
      await user.click(screen.getByTestId('playground-quick-user'));
      const passwordInput = screen.getByTestId('quick-create-password');
      await user.type(screen.getByTestId('quick-create-username'), 'test_bob');
      await user.clear(passwordInput);
      await user.click(screen.getByTestId('quick-create-submit'));

      expect(screen.getByText('密码至少 8 个字符')).toBeInTheDocument();
      expect(passwordInput).toHaveFocus();

      await user.type(passwordInput, 'Abcdef12');
      await user.type(screen.getByTestId('quick-create-email'), 'abc');
      await user.click(screen.getByTestId('quick-create-submit'));

      expect(screen.getByText('邮箱格式不正确')).toBeInTheDocument();
      expect(screen.getByTestId('quick-create-email')).toHaveFocus();
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('有未保存的改动时按 Esc 先弹「放弃未保存的修改？」：回车是继续编辑，点「放弃」才关闭且不发请求（AC-56）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      renderPage();
      await waitForReady();
      await user.click(screen.getByTestId('playground-quick-user'));
      await user.type(screen.getByTestId('quick-create-username'), 'test_x');
      await user.keyboard('{Escape}');

      expect(screen.getByTestId('discard-dialog')).toHaveTextContent('放弃未保存的修改？');
      expect(screen.getByTestId('discard-dialog-cancel')).toHaveTextContent('继续编辑');
      expect(screen.getByTestId('discard-dialog-cancel')).toHaveFocus();

      await user.keyboard('{Enter}');
      await waitFor(() => expect(screen.queryByTestId('discard-dialog')).not.toBeInTheDocument());
      expect(screen.getByTestId('quick-create-user-dialog')).toBeInTheDocument();
      expect(screen.getByTestId('quick-create-username')).toHaveValue('test_x');
      // 回车是继续编辑：焦点回到刚才在填的输入框，接着填就行
      await waitFor(() => expect(screen.getByTestId('quick-create-username')).toHaveFocus());

      await user.keyboard('{Escape}');
      expect(screen.getByTestId('discard-dialog')).toBeInTheDocument();
      await user.click(screen.getByTestId('discard-dialog-confirm'));

      await waitFor(() => expect(screen.queryByTestId('quick-create-user-dialog')).not.toBeInTheDocument());
      expect(screen.queryByTestId('discard-dialog')).not.toBeInTheDocument();
      expect(screen.getByTestId('playground-quick-user')).toHaveFocus();
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('「查看用户」跳到 /users?user=<id>，对话框关闭（AC-39）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      renderPage();
      await waitForReady();
      await user.click(screen.getByTestId('playground-quick-user'));
      await user.type(screen.getByTestId('quick-create-username'), 'test_carol');
      await user.click(screen.getByTestId('quick-create-submit'));
      await screen.findByTestId('quick-create-result');

      await user.click(screen.getByTestId('quick-create-result-view-user'));

      // 离开了本页：地址栏里的 ?user= 不归 Playground 管，不能在这里被消费掉
      await waitFor(() => expect(screen.getByTestId('location-echo')).toHaveTextContent('/users?user=42'));
      await waitFor(() => expect(screen.queryByTestId('quick-create-user-dialog')).not.toBeInTheDocument());
      expect(screen.queryByTestId('playground-quick-session-dialog')).not.toBeInTheDocument();
    });
  });

  describe('快速创建会话（AC-playground-40、42、57～62）', () => {
    it('以「我自己」创建：确认后切到 session-create、用管理员的 Key 发 {}、连接地址行出现、焦点落响应标题；不取任何用户的 Key（AC-40、64）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const fetchMock = stubFetch([{ method: 'POST', url: '/api/sessions', respond: () => created(CREATED_SESSION) }]);
      renderPage();
      await waitForReady();
      await user.click(screen.getByTestId('playground-quick-session'));

      const dialog = screen.getByTestId('playground-quick-session-dialog');
      expect(dialog).toHaveTextContent('创建一个浏览器会话？');
      expect(screen.getByTestId('playground-quick-session-identity')).toHaveTextContent(ADMIN_LABEL);
      expect(dialog).toHaveTextContent('将用你的 API Key 创建一个浏览器会话，默认请求体是 { }。');
      expect(dialog).toHaveTextContent('创建会话会消耗积分，直到会话结束。');
      expect(dialog).toHaveTextContent('没有可用机器或积分不足时，接口会返回错误。');
      expect(screen.getByTestId('playground-quick-session-confirm')).toHaveFocus();
      expect(fetchMock).not.toHaveBeenCalled();

      await user.click(screen.getByTestId('playground-quick-session-confirm'));

      await waitFor(() => expect(screen.getByTestId('playground-response-status')).toHaveTextContent('201 Created'));
      expect(screen.queryByTestId('playground-quick-session-dialog')).not.toBeInTheDocument();
      expect(screen.getByTestId('location-echo')).toHaveTextContent('/playground?ep=session-create');
      expect(screen.getByTestId('playground-json-body')).toHaveValue('{}');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // 请求头有 x-api-key 和 Content-Type，没有 Cookie
      expect(sessionCreateInit(fetchMock)).toEqual(
        expect.objectContaining({
          method: 'POST',
          headers: { 'x-api-key': API_KEY, 'Content-Type': 'application/json' },
          credentials: 'omit',
          body: '{}',
        })
      );
      expect(screen.getByTestId('playground-quick-session-result-ws')).toHaveTextContent(DIRECT_URL);
      expect(screen.getByRole('heading', { level: 2, name: '响应' })).toHaveFocus();
      expect(mockedGet).not.toHaveBeenCalledWith(USER_KEY_PATH, expect.anything());
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      // 快速创建会话不自动打开面板，只在「连接地址」行给出入口
      expect(screen.queryByTestId('playground-live-panel')).not.toBeInTheDocument();
    });

    it('取消：关闭、不发请求、地址栏不变、焦点回到「快速创建会话」（AC-42）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const fetchMock = stubFetch();
      renderPage('/playground?ep=session-get');
      await waitForReady();
      await user.click(screen.getByTestId('playground-quick-session'));
      await user.click(screen.getByTestId('playground-quick-session-cancel'));

      await waitFor(() => expect(screen.queryByTestId('playground-quick-session-dialog')).not.toBeInTheDocument());
      expect(screen.getByTestId('location-echo')).toHaveTextContent('/playground?ep=session-get');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.getByTestId('playground-quick-session')).toHaveFocus();
    });

    it('带 ?user=<id> 打开：对话框自动打开并预选该用户，地址栏里的 user 被删掉；预选身份只回显用户名、不取 Key（AC-61）', async () => {
      mockApi2();
      mockPost();
      const fetchMock = stubFetch();
      const { unmount } = renderPage(`/playground?user=${USER_ID}`);

      const dialog = await screen.findByTestId('playground-quick-session-dialog');
      await waitFor(() => expect(screen.getByTestId('playground-quick-session-identity')).toHaveTextContent(USER_NAME));
      expect(dialog).toHaveTextContent(
        `将用用户「${USER_NAME}」的 API Key 创建一个浏览器会话，积分从 ${USER_NAME} 扣，默认请求体是 { }。`
      );
      expect(screen.getByTestId('playground-quick-session-confirm')).toHaveFocus();
      expect(screen.getByTestId('location-echo')).toHaveTextContent(/^\/playground$/);
      expect(mockedGet).toHaveBeenCalledWith(USER_LOOKUP_PATH, idParams(USER_ID));
      expect(mockedGet).not.toHaveBeenCalledWith(USER_KEY_PATH, expect.anything());
      expect(fetchMock).not.toHaveBeenCalled();

      // 刷新（地址栏已经没有 user）后对话框不再自动打开
      unmount();
      renderPage('/playground');
      await waitForReady();
      expect(screen.queryByTestId('playground-quick-session-dialog')).not.toBeInTheDocument();
    });

    it('user 不是正整数：不自动打开对话框，同样从地址栏删掉', async () => {
      mockApi2();
      renderPage('/playground?user=abc');
      await waitForReady();

      expect(screen.queryByTestId('playground-quick-session-dialog')).not.toBeInTheDocument();
      expect(screen.getByTestId('location-echo')).toHaveTextContent(/^\/playground$/);
    });

    it('没有 API Key：「打开一个浏览器」和「快速创建会话」都禁用并带悬停提示，点了也不发请求、不开面板（AC-69）', async () => {
      const user = userEvent.setup();
      mockApi2({ apiKey: null });
      const fetchMock = stubFetch();
      renderPage();
      await screen.findByTestId('playground-key-generate');

      const browserButton = screen.getByTestId('playground-quick-browser');
      const sessionButton = screen.getByTestId('playground-quick-session');
      expect(browserButton).toBeDisabled();
      expect(browserButton).toHaveAttribute('title', '请先生成 API Key');
      expect(browserButton).toHaveTextContent('打开一个浏览器');
      expect(sessionButton).toBeDisabled();
      expect(sessionButton).toHaveAttribute('title', '请先生成 API Key');

      await user.click(browserButton);
      await user.click(sessionButton);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.queryByTestId('playground-live-panel')).not.toBeInTheDocument();
      expect(screen.queryByTestId('playground-quick-session-dialog')).not.toBeInTheDocument();
    });

    it('没有 Key 时从 ?user=<id> 进来：身份是别的用户就能创建；清除身份改回「我自己」后禁用并提示「请先生成 API Key」（AC-60）', async () => {
      const user = userEvent.setup();
      mockApi2({ apiKey: null });
      mockPost();
      renderPage(`/playground?user=${USER_ID}`);
      await screen.findByTestId('playground-quick-session-dialog');
      await waitFor(() => expect(screen.getByTestId('playground-quick-session-identity')).toHaveTextContent(USER_NAME));
      const confirm = screen.getByTestId('playground-quick-session-confirm');
      const dialog = screen.getByTestId('playground-quick-session-dialog');
      expect(confirm).toBeEnabled();
      expect(dialog).not.toHaveTextContent('请先生成 API Key');

      await user.click(screen.getByLabelText('清除选择'));

      expect(confirm).toBeDisabled();
      expect(dialog).toHaveTextContent('请先生成 API Key');
      expect(screen.getByTestId('playground-quick-session-identity')).toHaveTextContent(ADMIN_LABEL);
      expect(dialog).not.toHaveTextContent(`积分从 ${USER_NAME} 扣`);
    });

    it('替用户 U 创建：确认后先取 U 的 Key 再发创建请求，全程页面里不出现 U 的 Key；没有 Key 的用户在选项里不可选（AC-57、59）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const fetchMock = stubFetch([{ method: 'POST', url: '/api/sessions', respond: () => created(CREATED_SESSION) }]);
      renderPage();
      await waitForReady();
      await user.click(screen.getByTestId('playground-quick-session'));
      const dialog = screen.getByTestId('playground-quick-session-dialog');

      await user.click(within(screen.getByTestId('playground-quick-session-identity')).getByRole('combobox'));
      await user.type(screen.getByTestId('playground-quick-session-identity-input'), 'zhang');

      const noKeyOption = await screen.findByTestId('playground-quick-session-identity-option-8');
      expect(noKeyOption).toBeDisabled();
      expect(noKeyOption).toHaveTextContent('没有 API Key');
      expect(mockedGet).toHaveBeenCalledWith(
        '/api/admin/users',
        expect.objectContaining({
          params: { query: { page: '1', limit: '20', sort: 'username', order: 'asc', search: 'zhang' } },
        })
      );

      await user.click(screen.getByTestId('playground-quick-session-identity-option-7'));

      expect(dialog).toHaveTextContent(
        `将用用户「${USER_NAME}」的 API Key 创建一个浏览器会话，积分从 ${USER_NAME} 扣，默认请求体是 { }。`
      );
      // 选了 U 还没确认：不取 Key
      expect(mockedGet).not.toHaveBeenCalledWith(USER_KEY_PATH, expect.anything());

      await user.click(screen.getByTestId('playground-quick-session-confirm'));

      await waitFor(() => expect(screen.getByTestId('playground-response-status')).toHaveTextContent('201 Created'));
      // 先取 Key（恰好 1 次，取的是 U 的 ID），再发创建请求
      expect(callLog.filter((entry) => entry === `GET ${USER_KEY_PATH}`)).toHaveLength(1);
      expect(mockedGet).toHaveBeenCalledWith(USER_KEY_PATH, idParams(USER_ID));
      expect(callLog.indexOf(`GET ${USER_KEY_PATH}`)).toBeLessThan(callLog.indexOf('POST /api/sessions'));
      expect(sessionCreateInit(fetchMock)).toEqual(
        expect.objectContaining({
          method: 'POST',
          headers: { 'x-api-key': USER_KEY, 'Content-Type': 'application/json' },
          credentials: 'omit',
          body: '{}',
        })
      );
      expect(document.body.innerHTML).not.toContain(USER_KEY);
      expect(screen.queryByTestId('playground-live-panel')).not.toBeInTheDocument();

      // 面板从「连接地址」行打开：身份是「用户 U」（AC-85）
      await user.click(screen.getByTestId('playground-quick-session-view'));
      expect(await screen.findByTestId('playground-live-panel')).toHaveTextContent(`用户 ${USER_NAME}`);
    });

    it.each<[number, string]>([
      [404, '用户不存在'],
      [429, '操作过于频繁，请稍后再试'],
      [500, 'internal_error'],
    ])(
      '取 Key 失败（%i）：留在对话框里、Toast 带后端文案、不发创建请求、地址栏不变（AC-58）',
      async (status, message) => {
        const user = userEvent.setup();
        mockApi2({}, { [USER_KEY_PATH]: () => apiError(status, message) });
        mockPost();
        const fetchMock = stubFetch();
        renderPage(`/playground?user=${USER_ID}`);
        await screen.findByTestId('playground-quick-session-dialog');
        await waitFor(() =>
          expect(screen.getByTestId('playground-quick-session-identity')).toHaveTextContent(USER_NAME)
        );

        await user.click(screen.getByTestId('playground-quick-session-confirm'));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(`创建失败：${message}`));
        expect(screen.getByTestId('playground-quick-session-dialog')).toBeInTheDocument();
        expect(screen.getByTestId('playground-quick-session-identity')).toHaveTextContent(USER_NAME);
        expect(screen.getByTestId('playground-quick-session-confirm')).toBeEnabled();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByTestId('location-echo')).toHaveTextContent(/^\/playground$/);
      }
    );

    it('所选用户没有 Key：提示创建失败，留在对话框里', async () => {
      const user = userEvent.setup();
      mockApi2(
        {},
        { [USER_KEY_PATH]: () => okResponse(200, { success: true, data: { ...userDetail(), api_key: null } }) }
      );
      mockPost();
      const fetchMock = stubFetch();
      renderPage(`/playground?user=${USER_ID}`);
      await screen.findByTestId('playground-quick-session-dialog');

      await user.click(screen.getByTestId('playground-quick-session-confirm'));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('创建失败：该用户没有 API Key'));
      expect(screen.getByTestId('playground-quick-session-dialog')).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('积分不足（402）：对话框正常关闭、响应查看器显示错误摘要、连接地址行不出现、没有额外的 Toast（AC-62）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      stubFetch([
        {
          method: 'POST',
          url: '/api/sessions',
          respond: () => jsonResponse(402, 'Payment Required', { success: false, error: '积分不足' }),
        },
      ]);
      renderPage();
      await waitForReady();
      await user.click(screen.getByTestId('playground-quick-session'));
      await user.click(screen.getByTestId('playground-quick-session-confirm'));

      await waitFor(() => expect(screen.getByTestId('playground-response-status')).toHaveTextContent('402'));
      expect(screen.queryByTestId('playground-quick-session-dialog')).not.toBeInTheDocument();
      expect(screen.getByTestId('playground-response')).toHaveTextContent('错误信息：积分不足');
      expect(screen.queryByTestId('playground-quick-session-result-ws')).not.toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  it('「测试连接」并行发三个请求并逐项显示结果；verify 失败时只影响它自己那一行（AC-63）', async () => {
    const user = userEvent.setup();
    mockApi2();
    let verifyStatus = 200;
    const fetchMock = stubFetch([
      { method: 'GET', url: /\/api$/, respond: () => jsonResponse(200, 'OK', { success: true }) },
      { method: 'GET', url: /\/health$/, respond: () => jsonResponse(200, 'OK', { success: true }) },
      {
        method: 'GET',
        url: /\/api\/auth\/verify$/,
        respond: () => jsonResponse(verifyStatus, 'X', { success: verifyStatus === 200 }),
      },
    ]);
    renderPage();
    await waitForReady();

    await user.click(screen.getByTestId('playground-test-connection'));

    const result = await screen.findByTestId('playground-test-result');
    expect(result).toHaveTextContent('API 根 /api：200');
    expect(result).toHaveTextContent('健康检查 /health：200');
    expect(result).toHaveTextContent('API Key 认证 /api/auth/verify：200');
    const calls = fetchMock.mock.calls.map(([url, init]) => [String(url).replace(BASE, ''), init] as const);
    expect(calls.map(([url]) => url).sort()).toEqual(['/api', '/api/auth/verify', '/health']);
    for (const [url, init] of calls) {
      // 前两项不带凭证头；verify 带 x-api-key；三项都不带 Cookie
      expect(init?.headers).toEqual(url === '/api/auth/verify' ? { 'x-api-key': API_KEY } : {});
      expect(init?.credentials).toBe('omit');
    }

    verifyStatus = 401;
    await user.click(screen.getByTestId('playground-test-connection'));

    await waitFor(() => expect(result).toHaveTextContent('API Key 认证 /api/auth/verify：API Key 无效或已失效'));
    expect(result).toHaveTextContent('API 根 /api：200');
    expect(result).toHaveTextContent('健康检查 /health：200');
  });

  describe('打开一个浏览器与实时画面面板（AC-playground-68～86）', () => {
    it('不开对话框：切到 session-create、用管理员的 Key 发 {}，201 后面板打开、快速工具的按钮变成「查看实时画面」（AC-68、71）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const fetchMock = stubFetch([{ method: 'POST', url: '/api/sessions', respond: () => created(CREATED_SESSION) }]);
      renderPage();
      await waitForReady();

      const panel = await openBrowserPanel(user);

      expect(screen.queryByTestId('playground-quick-session-dialog')).not.toBeInTheDocument();
      expect(screen.getByTestId('location-echo')).toHaveTextContent('/playground?ep=session-create');
      expect(screen.getByTestId('playground-json-body')).toHaveValue('{}');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sessionCreateInit(fetchMock)).toEqual(
        expect.objectContaining({
          method: 'POST',
          headers: { 'x-api-key': API_KEY, 'Content-Type': 'application/json' },
          credentials: 'omit',
          body: '{}',
        })
      );
      expect(panel).toHaveTextContent(SESSION_SHORT_ID);
      expect(panel).toHaveTextContent(ADMIN_LABEL);
      await waitFor(() => expect(screen.getByTestId('playground-live-status')).toHaveTextContent('进行中'));
      expect(screen.getByTestId('playground-live-elapsed')).toHaveTextContent(/^已运行 \d{2}:\d{2}$/);
      const frame = screen.getByTestId('playground-live-frame');
      expect(frame).toHaveAttribute('src', viewerUrl(SESSION_ID));
      expect(frame).not.toHaveAttribute('sandbox');
      expect(screen.getByTestId('playground-quick-session-result-ws')).toHaveTextContent(DIRECT_URL);
      expect(screen.getByTestId('playground-quick-browser')).toHaveTextContent('查看实时画面');
      // 面板是刚建出会话后自动打开的：焦点带进面板，屏幕阅读器接着读「实时画面」
      expect(panel).toHaveFocus();
      // 除两处之外不读响应：会话详情的路径参数没有被自动填上（AC-82）
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.info).not.toHaveBeenCalled();
    });

    it('响应里的会话 ID 没有被自动填进别的端点（AC-82）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      stubFetch([{ method: 'POST', url: '/api/sessions', respond: () => created(CREATED_SESSION) }]);
      renderPage();
      await waitForReady();
      await openBrowserPanel(user);

      await user.click(endpointItem('session-get'));

      expect(screen.getByTestId('playground-path-param')).toHaveValue('');
      await user.click(endpointItem('session-release'));
      expect(screen.getByTestId('playground-path-param')).toHaveValue('');
    });

    it('已有没结束的会话：关面板只是收起（不发结束请求）；快速工具的按钮和连接地址行的按钮都只是重新打开，不再发创建请求（AC-70、73、84）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const fetchMock = stubFetch([{ method: 'POST', url: '/api/sessions', respond: () => created(CREATED_SESSION) }]);
      renderPage();
      await waitForReady();
      await openBrowserPanel(user);

      await user.click(screen.getByTestId('playground-live-close'));
      await waitFor(() => expect(screen.queryByTestId('playground-live-panel')).not.toBeInTheDocument());
      expect(screen.getByTestId('playground-quick-browser')).toHaveFocus();
      expect(mockedPost).not.toHaveBeenCalled();

      expect(screen.getByTestId('playground-quick-browser')).toHaveTextContent('查看实时画面');
      await user.click(screen.getByTestId('playground-quick-session-view'));
      expect(await screen.findByTestId('playground-live-panel')).toHaveTextContent(SESSION_SHORT_ID);
      // 重新打开已有的面板：不建新会话，也不挪焦点
      expect(screen.getByTestId('playground-quick-session-view')).toHaveFocus();

      await user.click(screen.getByTestId('playground-live-close'));
      await waitFor(() => expect(screen.queryByTestId('playground-live-panel')).not.toBeInTheDocument());
      await user.click(screen.getByTestId('playground-quick-browser'));
      expect(await screen.findByTestId('playground-live-panel')).toHaveTextContent(SESSION_SHORT_ID);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('焦点在面板里时按 Esc 收起面板，焦点回到快速工具的按钮；会话没有被结束（AC-79）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      stubFetch([{ method: 'POST', url: '/api/sessions', respond: () => created(CREATED_SESSION) }]);
      renderPage();
      await waitForReady();
      await openBrowserPanel(user);

      fireEvent.keyDown(screen.getByTestId('playground-live-close'), { key: 'Escape' });

      await waitFor(() => expect(screen.queryByTestId('playground-live-panel')).not.toBeInTheDocument());
      expect(screen.getByTestId('playground-quick-browser')).toHaveFocus();
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('会话结束以后：连接地址行还在但「查看实时画面」按钮消失，快速工具的按钮变回「打开一个浏览器」（AC-84）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const fetchMock = stubFetch([{ method: 'POST', url: '/api/sessions', respond: () => created(CREATED_SESSION) }]);
      renderPage();
      await waitForReady();
      await openBrowserPanel(user);
      await user.click(screen.getByTestId('playground-live-close'));
      await waitFor(() => expect(screen.queryByTestId('playground-live-panel')).not.toBeInTheDocument());

      // 在别处结束了这个会话：重新打开面板，轮询读到已结束
      mockApi2(
        {},
        {
          [SESSION_DETAIL_PATH]: () => okResponse(200, { success: true, data: sessionDetail(SESSION_ID, 'completed') }),
        }
      );
      mockPost();
      await user.click(screen.getByTestId('playground-quick-session-view'));
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'ended'));

      expect(screen.queryByTestId('playground-quick-session-view')).not.toBeInTheDocument();
      expect(screen.getByTestId('playground-quick-session-result-ws')).toHaveTextContent(DIRECT_URL);
      expect(screen.getByTestId('playground-quick-browser')).toHaveTextContent('打开一个浏览器');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('创建失败（503）：不开面板，错误留在响应查看器里，没有额外的 Toast（AC-41）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      stubFetch([
        {
          method: 'POST',
          url: '/api/sessions',
          respond: () => jsonResponse(503, 'Service Unavailable', { success: false, error: '没有可用的机器' }),
        },
      ]);
      renderPage();
      await waitForReady();
      await user.click(screen.getByTestId('playground-quick-browser'));

      await waitFor(() => expect(screen.getByTestId('playground-response-status')).toHaveTextContent('503'));
      expect(screen.getByTestId('playground-response')).toHaveTextContent('错误信息：没有可用的机器');
      // 不开面板：焦点落到响应查看器，错误才看得见
      expect(screen.getByRole('heading', { level: 2, name: '响应' })).toHaveFocus();
      expect(screen.queryByTestId('playground-live-panel')).not.toBeInTheDocument();
      expect(screen.queryByTestId('playground-quick-session-result-ws')).not.toBeInTheDocument();
      expect(screen.getByTestId('playground-quick-browser')).toHaveTextContent('打开一个浏览器');
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it.each<[string, Record<string, unknown>, string]>([
      ['两个都有时用 directUrl', CREATED_SESSION, DIRECT_URL],
      ['没有 directUrl 时用 browserWSEndpoint', { ...CREATED_SESSION, directUrl: undefined }, BROWSER_WS_URL],
    ])('连接地址行的值：%s；复制按钮复制这个地址（AC-64）', async (_label, data, expected) => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const writeText = stubClipboard();
      stubFetch([{ method: 'POST', url: '/api/sessions', respond: () => created(data) }]);
      renderPage();
      await waitForReady();
      await openBrowserPanel(user);

      const row = screen.getByTestId('playground-quick-session-result-ws');
      expect(row).toHaveTextContent('连接地址');
      expect(row).toHaveTextContent(expected);

      await user.click(screen.getByTestId('playground-quick-session-result-ws-copy'));

      expect(writeText).toHaveBeenCalledWith(expected);
      expect(toast.success).toHaveBeenCalledWith('已复制');
    });

    it('响应里两个地址都没有时这一行不出现；响应里没有 data.id 时面板留在原来的会话上', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      // 第一次：有会话 ID、没有连接地址；第二次：有连接地址、没有会话 ID
      const responses = [created({ id: SESSION_ID, status: 'connected' }), created({ directUrl: DIRECT_URL })];
      const fetchMock = stubFetch([
        { method: 'POST', url: '/api/sessions', respond: () => responses.shift() ?? created({}) },
      ]);
      renderPage();
      await waitForReady();
      await openBrowserPanel(user);

      expect(screen.queryByTestId('playground-quick-session-result-ws')).not.toBeInTheDocument();

      // 面板里「再开一个」：第二个响应没有 data.id，不开新面板
      await user.click(screen.getByTestId('playground-live-another'));
      await waitFor(() =>
        expect(screen.getByTestId('playground-quick-session-result-ws')).toHaveTextContent(DIRECT_URL)
      );
      expect(screen.getByTestId('playground-live-panel')).toHaveTextContent(SESSION_SHORT_ID);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(toast.info).not.toHaveBeenCalled();
    });

    it('「再开一个」：再发一次创建请求，面板切到新会话；上一个会话没有被结束并给出提示（AC-83）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const ids = [SESSION_ID, 'a1b2c3d4-0000-4000-8000-000000000002'];
      let createdCount = 0;
      const fetchMock = stubFetch([
        {
          method: 'POST',
          url: '/api/sessions',
          respond: () => created({ ...CREATED_SESSION, id: ids[createdCount++] }),
        },
      ]);
      renderPage();
      await waitForReady();
      await openBrowserPanel(user);

      await user.click(screen.getByTestId('playground-live-another'));

      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveTextContent('a1b2c3d4…'));
      expect(screen.queryByText(SESSION_SHORT_ID)).not.toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(toast.info).toHaveBeenCalledWith('上一个会话仍在运行，可以在会话管理页结束');
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('已结束的画面里点「再开一个」：建新的并提示「已重新创建会话」', async () => {
      const user = userEvent.setup();
      mockApi2(
        {},
        {
          [SESSION_DETAIL_PATH]: () => okResponse(200, { success: true, data: sessionDetail(SESSION_ID, 'completed') }),
        }
      );
      mockPost();
      const ids = [SESSION_ID, 'a1b2c3d4-0000-4000-8000-000000000002'];
      let createdCount = 0;
      const fetchMock = stubFetch([
        {
          method: 'POST',
          url: '/api/sessions',
          respond: () => created({ ...CREATED_SESSION, id: ids[createdCount++] }),
        },
      ]);
      renderPage();
      await waitForReady();
      const panel = await openBrowserPanel(user);
      await waitFor(() => expect(panel).toHaveAttribute('data-state', 'ended'));

      await user.click(screen.getByTestId('playground-live-another'));

      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveTextContent('a1b2c3d4…'));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(toast.info).toHaveBeenCalledWith('已重新创建会话');
    });

    it('离开页面不会结束会话，也不弹确认框（AC-81）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      stubFetch([{ method: 'POST', url: '/api/sessions', respond: () => created(CREATED_SESSION) }]);
      const { unmount } = renderPage();
      await waitForReady();
      await openBrowserPanel(user);

      unmount();

      expect(mockedPost).not.toHaveBeenCalled();
    });
  });
});

// ------------------------------------------------------------------------------------
// 对照验收清单补的页面级用例：覆盖的是 Phase 1 已经实现、但之前没有页面测试的行为
// ------------------------------------------------------------------------------------

/** 外壳已经取过当前用户：模拟地基的 [auth, me] 缓存里有数据 */
function SeedCurrentUser({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  if (!queryClient.getQueryData(['auth', 'me'])) queryClient.setQueryData(['auth', 'me'], meUser());
  return children;
}

/** 一直挂起、直到被取消的假 fetch */
function pendingFetch() {
  return vi.fn(
    (_input: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })
  );
}

describe('PlaygroundPage：对照验收清单补的用例', () => {
  beforeEach(() => {
    mockedGet.mockReset();
    mockedPost.mockReset();
    callLog.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('首屏只请求配置和我的 Key；当前用户已有缓存时不重发；不请求旧用户列表，也不取任何用户的 Key（AC-02、44）', async () => {
    mockApi2();
    mockPost();
    const fetchMock = stubFetch();
    renderWithApp(
      <>
        <LocationEcho />
        <SeedCurrentUser>
          <PlaygroundPage />
        </SeedCurrentUser>
      </>,
      { route: '/playground' }
    );

    await waitForReady();

    expect(callLog).toEqual(['GET /api/config', 'GET /api/users/me/api-key']);
    expect(fetchMock).not.toHaveBeenCalled();
    // 「快速创建会话」的对话框打开之前，页面上没有选用户的控件（端点目录自带的下拉框不算）
    expect(screen.queryByTestId('playground-quick-session-identity')).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(USER_KEY);
  });

  describe('端点浏览器（AC-playground-15、50）', () => {
    it('搜索：输入 session 只剩「会话」分组的 5 项；没有匹配时提示；Esc 清空搜索并恢复（AC-15）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      renderPage();
      await waitForReady();
      const search = screen.getByTestId('playground-endpoint-search');

      await user.type(search, 'session');

      expect(screen.getAllByTestId('playground-endpoint-item')).toHaveLength(5);
      expect(screen.getAllByTestId('playground-endpoint-group').map((el) => el.getAttribute('data-group'))).toEqual([
        'sessions',
      ]);

      await user.clear(search);
      await user.type(search, 'zzzz');

      expect(screen.getByText('没有匹配的端点')).toBeInTheDocument();
      expect(screen.queryByTestId('playground-endpoint-item')).toBeNull();

      await user.keyboard('{Escape}');

      expect(search).toHaveValue('');
      expect(screen.getAllByTestId('playground-endpoint-item')).toHaveLength(11);
    });

    it('点分组标题收起 / 展开分组；搜索时所有分组强制展开（AC-50）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      renderPage();
      await waitForReady();
      const filesGroup = screen
        .getAllByTestId('playground-endpoint-group')
        .find((el) => el.getAttribute('data-group') === 'files');
      if (!filesGroup) throw new Error('列表里没有「文件」分组');
      const groupTrigger = within(filesGroup).getByRole('button', { name: /^文件\s*\(2\)$/ });

      await user.click(groupTrigger);

      expect(screen.getAllByTestId('playground-endpoint-item')).toHaveLength(9);
      // 搜索时刚才收起的分组也强制展开
      await user.type(screen.getByTestId('playground-endpoint-search'), 'upload');

      expect(endpointItem('file-upload')).toBeInTheDocument();
      await user.clear(screen.getByTestId('playground-endpoint-search'));

      expect(screen.getAllByTestId('playground-endpoint-item')).toHaveLength(9);

      await user.click(groupTrigger);

      expect(screen.getAllByTestId('playground-endpoint-item')).toHaveLength(11);
    });
  });

  describe('重置 API Key（AC-playground-10～13）', () => {
    const REGENERATE_PATH = '/api/users/me/apikey/regenerate';
    const NEW_KEY = 'sk-new-key-9876543210abcd';

    it('点「重置」：出现确认框、文案照设计、焦点在「取消」、此时不发请求；Esc 关闭并回焦（AC-10、13）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      renderPage();
      await waitForReady();

      await user.click(screen.getByTestId('playground-key-reset'));

      const dialog = screen.getByTestId('playground-key-reset-dialog');
      expect(dialog).toHaveTextContent('重置 API Key？');
      expect(dialog).toHaveTextContent('重置后旧 Key 立即失效');
      expect(screen.getByTestId('playground-key-reset-dialog-cancel')).toHaveTextContent('取消');
      expect(screen.getByTestId('playground-key-reset-dialog-confirm')).toHaveTextContent('重置');
      expect(screen.getByTestId('playground-key-reset-dialog-cancel')).toHaveFocus();
      expect(mockedPost).not.toHaveBeenCalled();

      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByTestId('playground-key-reset-dialog')).not.toBeInTheDocument());
      expect(mockedPost).not.toHaveBeenCalled();
      // 确认框关掉后焦点回到「重置」（共享 ConfirmDialog 在下一拍才还焦点）
      await waitFor(() => expect(screen.getByTestId('playground-key-reset')).toHaveFocus());
    });

    it('确认后发 POST（没有请求体）：卡片展开显示新 Key，Toast 提示，旧的 Key 不再出现（AC-11）', async () => {
      const user = userEvent.setup();
      let currentKey = API_KEY;
      mockApi2({ apiKey: () => currentKey });
      mockPost({
        [REGENERATE_PATH]: () => {
          currentKey = NEW_KEY;
          return okResponse(200, { success: true, data: { api_key: NEW_KEY } });
        },
      });
      renderPage();
      await waitForReady();

      await user.click(screen.getByTestId('playground-key-reset'));
      await user.click(screen.getByTestId('playground-key-reset-dialog-confirm'));

      await waitFor(() => expect(screen.getByTestId('playground-key-value')).toHaveTextContent(NEW_KEY));
      expect(screen.getByTestId('playground-key-toggle')).toHaveTextContent('隐藏');
      expect(screen.queryByText(maskApiKey(API_KEY))).not.toBeInTheDocument();
      expect(toast.success).toHaveBeenCalledWith('API Key 已重置，旧 Key 已失效');
      expect(mockedPost).toHaveBeenCalledTimes(1);
      expect(mockedPost).toHaveBeenCalledWith(REGENERATE_PATH);
      // 「我的 API Key」重新取了一次，取到的是新 Key
      await waitFor(() => {
        const keyReads = callLog.filter((entry) => entry === 'GET /api/users/me/api-key');
        expect(keyReads).toHaveLength(2);
      });
    });

    it('被限流（429）：Toast 用后端文案，确认框照常关闭、焦点回到「重置」，卡片上的 Key 没变（AC-12）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost({ [REGENERATE_PATH]: () => apiError(429, '操作过于频繁，请稍后再试') });
      renderPage();
      await waitForReady();

      await user.click(screen.getByTestId('playground-key-reset'));
      await user.click(screen.getByTestId('playground-key-reset-dialog-confirm'));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('重置失败：操作过于频繁，请稍后再试', { duration: 6000 })
      );
      await waitFor(() => expect(screen.queryByTestId('playground-key-reset-dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByTestId('playground-key-reset')).toHaveFocus());
      expect(screen.getByTestId('playground-key-value')).toHaveTextContent(maskApiKey(API_KEY));
    });
  });

  describe('各鉴权方式的端点（AC-playground-29、30、66）', () => {
    it('登录态鉴权的端点：发送时靠 Cookie，不带 x-api-key（AC-66）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const fetchMock = stubFetch();
      renderPage('/playground?ep=me-put');
      await waitForReady();

      await user.click(screen.getByTestId('playground-send'));

      await waitFor(() => expect(screen.getByTestId('playground-response-status')).toHaveTextContent('200'));
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${BASE}/api/users/me`);
      expect(init).toEqual(
        expect.objectContaining({
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: '{}',
        })
      );
    });

    it('上传文件：没选文件不能发送；选了以后发 multipart（字段名 file），带 Cookie、不设 Content-Type（AC-30）', async () => {
      const user = userEvent.setup();
      mockApi2();
      mockPost();
      const fetchMock = stubFetch();
      renderPage('/playground?ep=file-upload');
      await waitForReady();

      const sendButton = screen.getByTestId('playground-send');
      expect(sendButton).toBeDisabled();
      expect(screen.getByText('未选择文件')).toBeInTheDocument();

      const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
      fireEvent.change(screen.getByTestId('playground-file-input'), { target: { files: [file] } });

      await waitFor(() => expect(sendButton).toBeEnabled());
      expect(screen.getByTestId('playground-code')).toHaveTextContent("-F 'file=@hello.txt'");
      await user.click(sendButton);

      await waitFor(() => expect(screen.getByTestId('playground-response-status')).toHaveTextContent('200'));
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${BASE}/api/files/upload`);
      expect(init?.method).toBe('POST');
      expect(init?.credentials).toBe('same-origin');
      expect(init?.headers).toEqual({});
      const body = init?.body;
      expect(body).toBeInstanceOf(FormData);
      expect((body as FormData).get('file')).toMatchObject({ name: 'hello.txt', size: 5 });
    });
  });

  describe('请求进行中（AC-playground-28、52）', () => {
    it('发送期间按钮变「发送中…」并禁用、出现「取消」；点取消后显示「请求已取消」，没有状态码', async () => {
      const user = userEvent.setup();
      const fetchMock = pendingFetch();
      vi.stubGlobal('fetch', fetchMock);
      mockApi2();
      mockPost();
      renderPage('/playground?ep=session-get');
      await waitForReady();
      await user.type(screen.getByTestId('playground-path-param'), 'abc');

      await user.click(screen.getByTestId('playground-send'));

      await waitFor(() => expect(screen.getByTestId('playground-send')).toHaveTextContent('发送中…'));
      expect(screen.getByTestId('playground-send')).toBeDisabled();
      expect(screen.getByTestId('playground-cancel')).toBeInTheDocument();
      expect(screen.getByTestId('playground-response')).toHaveTextContent('发送中…');

      await user.click(screen.getByTestId('playground-cancel'));

      await waitFor(() => expect(screen.getByTestId('playground-response')).toHaveTextContent('请求已取消'));
      expect(screen.queryByTestId('playground-response-status')).not.toBeInTheDocument();
      expect(screen.queryByTestId('playground-cancel')).not.toBeInTheDocument();
    });

    it('请求进行中切换端点：旧请求被中止，新端点的响应区是空态，之后也不会冒出旧请求的结果', async () => {
      const user = userEvent.setup();
      const fetchMock = pendingFetch();
      vi.stubGlobal('fetch', fetchMock);
      mockApi2();
      mockPost();
      renderPage('/playground?ep=session-get');
      await waitForReady();
      await user.type(screen.getByTestId('playground-path-param'), 'abc');
      await user.click(screen.getByTestId('playground-send'));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

      await user.click(endpointItem('session-list'));

      expect(screen.getByTestId('playground-response')).toHaveTextContent('还没有发送请求');
      await waitFor(() => expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true));
      expect(screen.getByTestId('playground-send')).toHaveTextContent('发送请求');
      expect(screen.getByTestId('playground-response')).toHaveTextContent('还没有发送请求');
      expect(screen.getByTestId('location-echo')).toHaveTextContent('/playground?ep=session-list');
    });
  });
});
