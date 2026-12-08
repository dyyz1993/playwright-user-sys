import type { StatusTone } from '@/lib/status-labels';
import type { PlaygroundAuth, PlaygroundGroup, PlaygroundMethod } from './types';

export const DEFAULT_ENDPOINT_ID = 'auth-verify';

export const ENDPOINT_GROUPS: readonly PlaygroundGroup[] = ['auth', 'sessions', 'me', 'files'];

export const ENDPOINT_GROUP_LABEL: Record<PlaygroundGroup, string> = {
  auth: '认证',
  sessions: '会话',
  me: '当前用户',
  files: '文件',
};

/** 方法徽标的颜色：GET 成功色、POST 信息色、PUT 警告色、DELETE 错误色 */
export const ENDPOINT_METHOD_TONE: Record<PlaygroundMethod, StatusTone> = {
  GET: 'success',
  POST: 'info',
  PUT: 'warning',
  DELETE: 'error',
};

export const AUTH_MODE_LABEL: Record<PlaygroundAuth, string> = {
  apiKey: 'API Key',
  cookie: '登录态',
};

/** 只作说明的卡片在标题行里显示的徽标 */
export const DISPLAY_ONLY_LABEL = '仅说明';

/** 发送按钮下方常驻的一行说明 */
export const PLAYGROUND_RATE_LIMIT_NOTE = '限流：全局 100 次/分钟；创建会话 20 次/分钟；文件上传 10 次/分钟';

export const JSON_DISPLAY_MAX_CHARS = 100_000;
export const JSON_TOO_LARGE_NOTE = `…（响应过大，只显示前 ${JSON_DISPLAY_MAX_CHARS} 个字符）`;

/** 实时画面面板查会话状态的间隔 */
export const LIVE_POLL_INTERVAL_MS = 10_000;

/** 会话的三个终态（和后端的 TERMINAL_STATUSES 一致）：状态到了就停止轮询 */
export const SESSION_TERMINAL_STATUSES = ['completed', 'expired', 'error'] as const;

/** 实时画面面板的底部说明（不写具体分钟数） */
export const LIVE_FOOTER_NOTE = '关闭面板不会结束会话，计费继续；长时间没有操作时会被服务端自动回收。';

/** 视口宽度达到这个条件时实时画面面板是停靠在右侧的栏，否则是盖满视口的全屏层 */
export const LIVE_PANEL_DESKTOP_MEDIA = '(min-width: 1280px)';

/** 点「重新连接」后查看器要一点时间才能连上：隔这么久再查一次会话状态 */
export const LIVE_RECONNECT_REFETCH_DELAY_MS = 2_000;

/** 身份选择器里没有 API Key 的用户：选项置灰并标注这句（共享 UserSelect 的 disabledReason） */
export const NO_API_KEY_USER_OPTION = '没有 API Key';

export const NETWORK_ERROR_TEXT = '网络连接失败，请检查网络后重试';

/** 需要 API Key 的按钮在没有 Key 时禁用，悬停（title）提示这一句 */
export const NO_API_KEY_HINT = '请先生成 API Key';

export const SEND_SHORTCUT_LABEL_MAC = '⌘+Enter 发送';
export const SEND_SHORTCUT_LABEL_OTHER = 'Ctrl+Enter 发送';

/** 示例代码里的占位符：代码块经常被截图、贴进文档，永远不写真实的 Key、令牌和密码 */
export const YOUR_API_KEY = 'YOUR_API_KEY';
export const YOUR_JWT = 'YOUR_JWT';
export const YOUR_USERNAME = 'YOUR_USERNAME';
export const YOUR_PASSWORD = 'YOUR_PASSWORD';

/** 文件上传的示例里还没选文件时用的文件名 */
export const SAMPLE_FILE_NAME = 'example.png';

/** 短于这个长度的串不做密钥替换（替换会把正常内容改坏） */
export const REDACT_MIN_SECRET_LENGTH = 8;
