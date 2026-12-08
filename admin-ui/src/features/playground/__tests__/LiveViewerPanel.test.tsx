import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { renderWithApp } from '@/test/render';
import { viewerUrl } from '@/lib/viewer';
import { LIVE_POLL_INTERVAL_MS } from '../constants';
import { LiveViewerPanel } from '../components/LiveViewerPanel';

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

const SESSION_ID = '6d1f4b8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const SHORT_ID = '6d1f4b8e…';
const ME = '我自己（admin）';
/** 2026-12-09 10:00:00（本地时区） */
const NOW = new Date(2026, 11, 9, 10, 0, 0).getTime();
/** openapi-fetch 调 client 时传的是路径模板，真正的 ID 在 params.path 里 */
const DETAIL_PATH = '/api/admin/sessions/{id}';
const RELEASE_PATH = '/api/admin/sessions/{id}/release';

function ago(seconds: number): string {
  return new Date(NOW - seconds * 1000).toISOString();
}

/** 会话刚建出来 29 秒：start_time 比 now 早 29 秒 */
function detailResponse(status: string, patch: Record<string, unknown> = {}) {
  return {
    data: {
      success: true,
      data: {
        id: SESSION_ID,
        user_id: 1,
        machine_id: null,
        port: null,
        options: null,
        status,
        start_time: ago(29),
        end_time: null,
        duration: 29,
        credits_used: 0,
        created_at: ago(40),
        username: 'admin',
        machine_name: null,
        machine_ip: null,
        machine_proxy_port: null,
        last_activity: null,
        error_message: null,
        screenshot_url: null,
        updated_at: ago(1),
        ...patch,
      },
    },
    error: undefined,
    response: new Response(null, { status: 200 }),
  } as never;
}

function detailError(status: number, message: string) {
  return {
    data: undefined,
    error: { success: false, error: message },
    response: new Response(null, { status }),
  } as never;
}

function releaseResponse(status: number, body: Record<string, unknown>) {
  return {
    data: status === 200 ? body : undefined,
    error: status === 200 ? undefined : body,
    response: new Response(null, { status }),
  } as never;
}

function panelElement(props: Partial<ComponentProps<typeof LiveViewerPanel>> = {}) {
  const merged: ComponentProps<typeof LiveViewerPanel> = {
    sessionId: SESSION_ID,
    identity: ME,
    open: true,
    creating: false,
    onClose: () => {},
    onCreateAnother: () => {},
    ...props,
  } as ComponentProps<typeof LiveViewerPanel>;
  return <LiveViewerPanel {...merged} />;
}

function renderPanel(props: Partial<ComponentProps<typeof LiveViewerPanel>> = {}) {
  const onClose = vi.fn();
  const onCreateAnother = vi.fn();
  const onEndedChange = vi.fn();
  const current = () => panelElement({ onClose, onCreateAnother, onEndedChange, ...props });
  const view = renderWithApp(current(), { route: '/' });
  // 重新渲染时要带着同一套 Provider（直接 view.rerender 一个裸组件会丢掉 QueryClient）
  const rerenderPanel = (next: Partial<ComponentProps<typeof LiveViewerPanel>> = {}) =>
    view.rerender(
      <QueryClientProvider client={view.queryClient}>
        <MemoryRouter initialEntries={['/']}>
          {panelElement({ onClose, onCreateAnother, onEndedChange, ...props, ...next })}
        </MemoryRouter>
      </QueryClientProvider>
    );
  return { ...view, onClose, onCreateAnother, onEndedChange, rerenderPanel };
}

/** 默认的状态查询：进行中 */
function mockDetailConnected() {
  mockedGet.mockImplementation(((_path: string) => Promise.resolve(detailResponse('connected'))) as never);
}

/** 一直不返回的状态查询（第一次状态还没回来） */
function mockDetailPending() {
  mockedGet.mockImplementation(((_path: string) => new Promise(() => {})) as never);
}

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // 只把 Date 换成固定的「现在」：已运行时长的断言不受真实时间影响，其余定时器照常
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LiveViewerPanel', () => {
  describe('开关与轮询', () => {
    it('面板关着（open = false）：不渲染面板，也不查会话状态（AC-playground-73、86）', async () => {
      mockDetailConnected();
      const { rerenderPanel } = renderPanel({ open: false });

      expect(screen.queryByTestId('playground-live-panel')).not.toBeInTheDocument();
      await flush();
      expect(mockedGet).not.toHaveBeenCalled();

      // 打开面板：开始查状态
      rerenderPanel({ open: true });
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));
      expect(mockedGet).toHaveBeenCalledTimes(1);
    });

    it('打开期间每 10 秒查一次状态；关掉面板就停；状态到了终态就不再请求（AC-playground-86）', async () => {
      vi.useFakeTimers({ now: NOW });
      expect(LIVE_POLL_INTERVAL_MS).toBe(10_000);
      let nextStatus = 'connected';
      // 每一次查的都是这一个会话
      mockedGet.mockImplementation(((_path: string, init?: { params?: { path?: { id?: string } } }) => {
        expect(_path).toBe(DETAIL_PATH);
        expect(init?.params?.path?.id).toBe(SESSION_ID);
        return Promise.resolve(detailResponse(nextStatus, nextStatus === 'completed' ? { end_time: ago(5) } : {}));
      }) as never);
      const { rerenderPanel } = renderPanel();

      await flush();
      expect(mockedGet).toHaveBeenCalledTimes(1);

      // 21 秒内：相邻两次间隔 10 秒，至少 2 次、至多 4 次
      await flush(21_000);
      expect(mockedGet.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(mockedGet.mock.calls.length).toBeLessThanOrEqual(4);
      const beforeClose = mockedGet.mock.calls.length;

      rerenderPanel({ open: false });
      await flush(12_000);
      expect(mockedGet).toHaveBeenCalledTimes(beforeClose);

      // 重新打开后会再查一次；这次状态是已结束，之后不再轮询
      nextStatus = 'completed';
      rerenderPanel();
      await flush();
      const afterReopen = mockedGet.mock.calls.length;
      expect(afterReopen).toBe(beforeClose + 1);
      await flush(12_000);
      expect(mockedGet).toHaveBeenCalledTimes(afterReopen);
    });

    it('状态查询失败后不再自动重试，点「重试」才再查（AC-playground-78）', async () => {
      vi.useFakeTimers({ now: NOW });
      mockedGet.mockResolvedValue(detailError(404, 'Not Found'));
      renderPanel();

      await flush(25_000);

      expect(mockedGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('五种画面（AC-playground-78）', () => {
    it('连接中：第一次状态还没回来时是骨架 +「正在连接实时画面…」，徽标「创建中」，没有 iframe', async () => {
      mockDetailPending();
      renderPanel();

      const panel = screen.getByTestId('playground-live-panel');
      expect(panel).toHaveAttribute('data-state', 'connecting');
      expect(panel).toHaveTextContent('正在连接实时画面…');
      expect(screen.getByTestId('playground-live-status')).toHaveTextContent('创建中');
      expect(screen.queryByTestId('playground-live-frame')).not.toBeInTheDocument();
      expect(panel.querySelector('[data-slot="skeleton"]')).not.toBeNull();
      // 时长还没法算：显示「—」
      expect(screen.getByTestId('playground-live-elapsed')).toHaveTextContent('—');
    });

    it('连接中：会话状态是 created', async () => {
      mockedGet.mockResolvedValue(detailResponse('created'));
      renderPanel();

      await waitFor(() =>
        expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'connecting')
      );
      expect(screen.getByTestId('playground-live-status')).toHaveTextContent('创建中');
    });

    it('进行中：显示 iframe，地址是 viewerUrl(id)，不带 token 和 sandbox，allow 正确（AC-playground-71、72）', async () => {
      mockDetailConnected();
      renderPanel();

      const frame = await screen.findByTestId('playground-live-frame');
      expect(frame.tagName).toBe('IFRAME');
      expect(frame).toHaveAttribute('src', viewerUrl(SESSION_ID));
      expect(frame.getAttribute('src')).not.toContain('token');
      expect(frame).not.toHaveAttribute('sandbox');
      expect(frame).toHaveAttribute('allow', 'fullscreen; clipboard-read; clipboard-write');
      expect(frame).toHaveAttribute('title', `会话 ${SHORT_ID} 的实时画面`);
      expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running');
    });

    it('头部：会话 ID 前 8 位 + …、复制按钮复制完整 ID、身份、状态徽标、已运行 mm:ss', async () => {
      mockDetailConnected();
      renderPanel();

      const panel = await screen.findByTestId('playground-live-panel');
      await waitFor(() => expect(screen.getByTestId('playground-live-status')).toHaveTextContent('进行中'));
      expect(within(panel).getByText(SHORT_ID)).toBeInTheDocument();
      expect(panel).not.toHaveTextContent(SESSION_ID);
      expect(panel).toHaveTextContent(ME);
      expect(screen.getByTestId('playground-live-status')).toHaveTextContent('进行中');
      expect(screen.getByTestId('playground-live-elapsed')).toHaveTextContent('已运行 00:29');
      expect(screen.getByTestId('playground-live-release')).toHaveTextContent('结束会话');

      const copyButton = screen.getByTestId('playground-live-id-copy');
      expect(copyButton).toHaveAccessibleName('复制会话 ID');
      // userEvent 自带一个剪贴板桩：复制完可以从它读回
      const user = userEvent.setup();
      await user.click(copyButton);
      expect(await navigator.clipboard.readText()).toBe(SESSION_ID);
      expect(toast.success).toHaveBeenCalledWith('已复制');
    });

    it('已运行超过一小时：分钟位照常累加，不进位成小时', async () => {
      mockedGet.mockResolvedValue(detailResponse('connected', { start_time: ago(3_725) }));
      renderPanel();

      await waitFor(() => expect(screen.getByTestId('playground-live-elapsed')).toHaveTextContent('已运行 62:05'));
    });

    it('已断开：画面上盖遮罩 +「连接已断开」+「重新连接」；点「重新连接」重新加载 iframe 并重查状态，不重新建会话', async () => {
      mockedGet.mockResolvedValue(detailResponse('disconnected'));
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() =>
        expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'disconnected')
      );

      const first = screen.getByTestId('playground-live-frame');
      expect(screen.getByTestId('playground-live-status')).toHaveTextContent('已断开');
      expect(screen.getByText('连接已断开')).toBeInTheDocument();
      const getCallsBefore = mockedGet.mock.calls.length;

      await user.click(screen.getByTestId('playground-live-retry'));

      const second = screen.getByTestId('playground-live-frame');
      expect(second).not.toBe(first);
      expect(second).toHaveAttribute('src', viewerUrl(SESSION_ID));
      await waitFor(() => expect(mockedGet.mock.calls.length).toBe(getCallsBefore + 1));
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it.each([
      ['completed', '已完成'],
      ['expired', '已过期'],
      ['error', '异常'],
    ])(
      '已结束（%s）：完成图标 +「会话已结束」+「运行了 …」+「再开一个」，徽标「%s」，没有「结束会话」和底部说明',
      async (status, label) => {
        mockedGet.mockResolvedValue(detailResponse(status, { end_time: ago(5), duration: 24 }));
        renderPanel();
        await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'ended'));

        const panel = screen.getByTestId('playground-live-panel');
        expect(panel).toHaveTextContent('会话已结束');
        expect(panel).toHaveTextContent('运行了 24 秒');
        expect(screen.getByTestId('playground-live-status')).toHaveTextContent(label);
        expect(screen.queryByTestId('playground-live-release')).not.toBeInTheDocument();
        expect(screen.queryByTestId('playground-live-frame')).not.toBeInTheDocument();
        expect(screen.queryByText(/关闭面板不会结束会话/)).not.toBeInTheDocument();
        expect(screen.getAllByTestId('playground-live-another')).toHaveLength(1);
      }
    );

    it('状态查询失败（404）：「无法显示实时画面」+「会话已结束或机器不在线」+「重试」，徽标和时长是「—」；重试会重查', async () => {
      mockedGet.mockResolvedValue(detailError(404, 'Not Found'));
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'failed'));

      const panel = screen.getByTestId('playground-live-panel');
      expect(panel).toHaveTextContent('无法显示实时画面');
      expect(panel).toHaveTextContent('会话已结束或机器不在线');
      expect(screen.getByTestId('playground-live-status')).toHaveTextContent('—');
      expect(screen.getByTestId('playground-live-elapsed')).toHaveTextContent('—');
      expect(screen.queryByTestId('playground-live-frame')).not.toBeInTheDocument();

      await user.click(screen.getByTestId('playground-live-retry'));

      await waitFor(() => expect(mockedGet).toHaveBeenCalledTimes(2));
    });

    it('网络失败（请求直接抛错）也是「连接失败」画面', async () => {
      mockedGet.mockRejectedValue(new TypeError('Failed to fetch'));
      renderPanel();

      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'failed'));
      expect(screen.getByText('无法显示实时画面')).toBeInTheDocument();
    });

    it('没见过的状态按「进行中」处理：照常显示画面', async () => {
      mockedGet.mockResolvedValue(detailResponse('paused'));
      renderPanel();

      expect(await screen.findByTestId('playground-live-frame')).toBeInTheDocument();
      expect(screen.getByTestId('playground-live-status')).toHaveTextContent('paused');
    });

    it('会话结束时把结果告诉页面（onEndedChange）', async () => {
      mockedGet.mockResolvedValue(detailResponse('connected'));
      const { onEndedChange, rerenderPanel } = renderPanel();

      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));
      mockedGet.mockResolvedValue(detailResponse('completed', { end_time: ago(2) }));
      // 重新打开面板：再查一次，读到已结束
      rerenderPanel({ open: false });
      rerenderPanel();

      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'ended'));
      expect(onEndedChange).toHaveBeenLastCalledWith(true);
    });
  });

  describe('头部操作', () => {
    it('「关闭」只调 onClose，不发结束请求；会话没有被结束（AC-playground-73）', async () => {
      mockDetailConnected();
      const user = userEvent.setup();
      const { onClose } = renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));

      await user.click(screen.getByTestId('playground-live-close'));

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('焦点在面板里时按 Esc 收起面板（桌面停靠栏也一样，AC-playground-79）', async () => {
      mockDetailConnected();
      const { onClose } = renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));

      fireEvent.keyDown(screen.getByTestId('playground-live-close'), { key: 'Escape' });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('停靠栏形态（桌面）：打开时不抢焦点，左侧内容照常可用', async () => {
      mockDetailConnected();
      renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));

      expect(screen.getByTestId('playground-live-panel')).not.toHaveFocus();
      expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('role', 'complementary');
    });

    it('停靠栏形态：focusOnOpen（刚建出会话后自动打开）时把焦点带进面板', async () => {
      mockDetailConnected();
      renderPanel({ focusOnOpen: true });

      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));

      expect(screen.getByTestId('playground-live-panel')).toHaveFocus();
    });

    it('全屏层形态（窄屏）：打开时把焦点挪进面板，Tab 在面板里循环、不会跑到被盖住的页面上', async () => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn((query: string) => ({
          matches: false,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }))
      );
      mockDetailConnected();
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));

      expect(screen.getByTestId('playground-live-panel')).toHaveFocus();

      const first = screen.getByTestId('playground-live-open');
      const last = screen.getByTestId('playground-live-another');
      last.focus();
      await user.tab();
      expect(first).toHaveFocus();
      await user.tab({ shift: true });
      expect(last).toHaveFocus();
    });

    it('「新标签页打开」用的是 viewerUrl 的同一份地址，不带 token', async () => {
      mockDetailConnected();
      const open = vi.fn();
      vi.stubGlobal('open', open);
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));

      await user.click(screen.getByTestId('playground-live-open'));

      expect(open).toHaveBeenCalledWith(viewerUrl(SESSION_ID), '_blank', 'noopener,noreferrer');
      expect(open.mock.calls[0][0]).not.toContain('token');
    });

    it('底部的「再开一个」调 onCreateAnother，不结束当前会话（AC-playground-83）', async () => {
      mockDetailConnected();
      const user = userEvent.setup();
      const { onCreateAnother } = renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));
      expect(screen.getByText(/关闭面板不会结束会话/)).toBeInTheDocument();

      await user.click(screen.getByTestId('playground-live-another'));

      expect(onCreateAnother).toHaveBeenCalledTimes(1);
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('已结束画面上的「再开一个」也调 onCreateAnother', async () => {
      mockedGet.mockResolvedValue(detailResponse('expired', { end_time: ago(9) }));
      const user = userEvent.setup();
      const { onCreateAnother } = renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'ended'));

      await user.click(screen.getByTestId('playground-live-another'));

      expect(onCreateAnother).toHaveBeenCalledTimes(1);
    });

    it('身份文案：替别的用户建的会话显示「用户 U」（AC-playground-85）', async () => {
      mockDetailConnected();
      renderPanel({ identity: '用户 zhangwei' });

      expect(await screen.findByTestId('playground-live-panel')).toHaveTextContent('用户 zhangwei');
    });
  });

  describe('结束会话（AC-playground-74～77）', () => {
    it('点「结束会话」先弹确认框：文案照设计、焦点在「取消」；点取消不发请求', async () => {
      mockDetailConnected();
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));

      await user.click(screen.getByTestId('playground-live-release'));

      const confirm = screen.getByTestId('playground-live-release-confirm');
      expect(confirm).toHaveTextContent('结束这个会话？');
      expect(confirm).toHaveTextContent('浏览器会被关闭，正在进行的操作会中断。此操作不可撤销。');
      expect(screen.getByTestId('playground-live-release-confirm-cancel')).toHaveTextContent('取消');
      expect(screen.getByTestId('playground-live-release-confirm-confirm')).toHaveTextContent('结束会话');
      expect(screen.getByTestId('playground-live-release-confirm-cancel')).toHaveFocus();

      await user.click(screen.getByTestId('playground-live-release-confirm-cancel'));

      await waitFor(() => expect(screen.queryByTestId('playground-live-release-confirm')).not.toBeInTheDocument());
      expect(mockedPost).not.toHaveBeenCalled();
      expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running');
      // 确认框关掉后焦点回到「结束会话」
      await waitFor(() => expect(screen.getByTestId('playground-live-release')).toHaveFocus());
    });

    it('确认框开着时按 Esc 只关确认框，不收起面板', async () => {
      mockDetailConnected();
      const user = userEvent.setup();
      const { onClose } = renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));
      await user.click(screen.getByTestId('playground-live-release'));

      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByTestId('playground-live-release-confirm')).not.toBeInTheDocument());
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByTestId('playground-live-panel')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId('playground-live-release')).toHaveFocus());
    });

    it('200：发结束请求（无请求体）→ Toast「会话已结束」→ 面板进入「已结束」，不再有「结束会话」（AC-playground-74）', async () => {
      mockDetailConnected();
      let resolveRelease: (value: unknown) => void = () => {};
      mockedPost.mockImplementation(
        (() =>
          new Promise((resolve) => {
            resolveRelease = resolve;
          })) as never
      );
      const user = userEvent.setup();
      const { onEndedChange } = renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));
      await user.click(screen.getByTestId('playground-live-release'));

      await user.click(screen.getByTestId('playground-live-release-confirm-confirm'));

      await waitFor(() => expect(mockedPost).toHaveBeenCalledTimes(1));
      // 只带路径参数：没有请求体
      expect(mockedPost).toHaveBeenCalledWith(RELEASE_PATH, { params: { path: { id: SESSION_ID } } });
      // 进行中：按钮是加载态并禁用
      expect(screen.getByTestId('playground-live-release-confirm-confirm')).toBeDisabled();

      await act(async () => {
        resolveRelease(
          releaseResponse(200, { success: true, data: { id: SESSION_ID, status: 'completed', end_time: ago(0) } })
        );
      });

      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'ended'));
      expect(screen.queryByTestId('playground-live-release-confirm')).not.toBeInTheDocument();
      expect(toast.success).toHaveBeenCalledWith('会话已结束');
      expect(toast.error).not.toHaveBeenCalled();
      expect(screen.queryByTestId('playground-live-release')).not.toBeInTheDocument();
      expect(screen.getByTestId('playground-live-panel')).toHaveTextContent('会话已结束');
      expect(screen.getByTestId('playground-live-elapsed')).toHaveTextContent(/运行了 \d+ 秒/);
      expect(onEndedChange).toHaveBeenLastCalledWith(true);
      // 「结束会话」按钮已经不在了：焦点留在面板里，屏幕阅读器接着读「会话已结束」
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveFocus());
    });

    it('409（已在别处结束）：和 200 一样，Toast「会话已结束」，不显示后端的错误码（AC-playground-75）', async () => {
      mockDetailConnected();
      mockedPost.mockResolvedValue(releaseResponse(409, { success: false, error: 'session_already_finished' }));
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));
      await user.click(screen.getByTestId('playground-live-release'));

      await user.click(screen.getByTestId('playground-live-release-confirm-confirm'));

      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'ended'));
      expect(toast.success).toHaveBeenCalledWith('会话已结束');
      expect(toast.error).not.toHaveBeenCalled();
      expect(screen.queryByTestId('playground-live-release-confirm')).not.toBeInTheDocument();
    });

    it('404：Toast「会话不存在或已被删除」，面板进入「已结束」（AC-playground-76）', async () => {
      mockDetailConnected();
      mockedPost.mockResolvedValue(releaseResponse(404, { success: false, error: '会话不存在' }));
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));
      await user.click(screen.getByTestId('playground-live-release'));

      await user.click(screen.getByTestId('playground-live-release-confirm-confirm'));

      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'ended'));
      expect(toast.error).toHaveBeenCalledWith('会话不存在或已被删除');
      expect(toast.success).not.toHaveBeenCalled();
    });

    it('500：Toast「结束会话失败：{后端 error}」，确认框关闭，面板保持进行中、可以再试（AC-playground-77）', async () => {
      mockDetailConnected();
      mockedPost.mockResolvedValue(releaseResponse(500, { success: false, error: 'internal_error' }));
      const user = userEvent.setup();
      const { onEndedChange } = renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));
      await user.click(screen.getByTestId('playground-live-release'));

      await user.click(screen.getByTestId('playground-live-release-confirm-confirm'));

      await waitFor(() => expect(screen.queryByTestId('playground-live-release-confirm')).not.toBeInTheDocument());
      expect(toast.error).toHaveBeenCalledWith('结束会话失败：internal_error');
      expect(toast.success).not.toHaveBeenCalled();
      expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running');
      expect(screen.getByTestId('playground-live-release')).toBeInTheDocument();
      expect(onEndedChange).toHaveBeenLastCalledWith(false);
      await waitFor(() => expect(screen.getByTestId('playground-live-release')).toHaveFocus());
    });

    it('网络失败：Toast 里是固定的网络说明', async () => {
      mockDetailConnected();
      mockedPost.mockRejectedValue(new TypeError('Failed to fetch'));
      const user = userEvent.setup();
      renderPanel();
      await waitFor(() => expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running'));
      await user.click(screen.getByTestId('playground-live-release'));

      await user.click(screen.getByTestId('playground-live-release-confirm-confirm'));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('结束会话失败：网络连接失败，请检查网络后重试'));
      expect(screen.getByTestId('playground-live-panel')).toHaveAttribute('data-state', 'running');
    });
  });
});
