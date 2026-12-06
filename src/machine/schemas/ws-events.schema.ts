import { z } from 'zod';
import { safeFileIdSchema } from './file.schema.js';

/**
 * `/ws/<sessionId>/events` 入站消息的 schema。
 *
 * 信封：`{ type, data?, event? }`。消息格式以 public/browser-viewer/browser-viewer.js 为准。
 * 分两类：
 * - 热路径（每次鼠标移动/按键都会发）：只校验用到的字段，失败就忽略，绝不断连接；
 * - 控制类：失败回一条失败响应并忽略。
 *
 * 对象 schema 不加 `.strict()`，未知字段放行（viewer 会带 timestamp、code 之类的附加字段）。
 */

export const WS_MESSAGE_MAX_BYTES = 2 * 1024 * 1024;

// ---- 通用字段 ----

/** 有限数字即可，NaN / Infinity 不能进 JSON，这里防御的是解码后的异常值 */
const coord = z.number().finite().min(-100000).max(100000);
const nonNegCoord = z.number().finite().min(0).max(10000);
const selector = z.string().max(2048);
const booleanish = z.boolean().optional();
const key = z.string().max(64);
export const URL_MAX_LENGTH = 8192;

export const MAX_INPUT_VALUE_LENGTH = 20_000;
export const MAX_PASTE_TEXT_LENGTH = 200_000;
export const MAX_UPLOAD_SIZE = 100 * 1024 * 1024;
export const MAX_TOTAL_CHUNKS = 100_000;
/**
 * 单个分片解码前的 base64 长度上限。连同 JSON 外壳要装得进整条消息的上限 WS_MESSAGE_MAX_BYTES，
 * 所以取 1.5MB（解码后约 1.1MB）；取成和整条消息一样大的话，刚好合规的分片会被整条消息的上限拒掉
 */
export const MAX_CHUNK_BASE64_LENGTH = 1536 * 1024;

// ---- 信封 ----

// passthrough：injectFile / tab / 旧版 paste 的业务字段就在信封顶层，不能被剥掉
export const wsEnvelopeSchema = z
  .object({
    type: z.string().min(1).max(64),
    data: z.unknown().optional(),
    event: z.unknown().optional(),
  })
  .passthrough();
export type WsEnvelope = z.infer<typeof wsEnvelopeSchema>;

// ---- 热路径 ----

/**
 * 鼠标按键：'left' / 'middle' / 'right'（remote-control.html、chrome-viewer），
 * 或浏览器 MouseEvent.button 的数字 0 / 1 / 2（browser-viewer.js 直接透传 e.button）
 */
const mouseButton = z.union([z.string().max(32), z.number().int().min(0).max(2)]);

/** 鼠标类（含 touch / contextmenu 别名）：只认坐标、按键、点击次数 */
export const mouseDataSchema = z.object({
  x: coord.optional(),
  y: coord.optional(),
  deltaX: coord.optional(),
  deltaY: coord.optional(),
  clickCount: z.number().int().min(1).max(10).optional(),
  button: mouseButton.optional(),
});
export type MouseData = z.infer<typeof mouseDataSchema>;

/** 键盘类：key 会被直接喂给 puppeteer 的 KeyInput */
export const keyDataSchema = z.object({
  key: key.optional(),
  code: z.string().max(64).optional(),
  ctrlKey: booleanish,
  shiftKey: booleanish,
  altKey: booleanish,
  metaKey: booleanish,
});
export type KeyData = z.infer<typeof keyDataSchema>;

/** `event` 包装的内层事件：`{ type, data?, timestamp? }`（remote-control.html 把字段摊在 event 上） */
export const wrappedEventSchema = z.object({
  type: z.string().min(1).max(64),
  data: z.unknown().optional(),
});
export type WrappedEvent = z.infer<typeof wrappedEventSchema>;

/** remote-control.html 的 updateClip / 其它带尺寸的消息：有则必须是正数且 ≤ 10000 */
export const clipShapeSchema = z.object({
  x: nonNegCoord,
  y: nonNegCoord,
  width: z.number().finite().positive().max(10000),
  height: z.number().finite().positive().max(10000),
});
export type ClipRect = z.infer<typeof clipShapeSchema>;
export const clipShapeInputSchema = clipShapeSchema.partial();
export type ClipShape = z.infer<typeof clipShapeInputSchema>;

/**
 * viewer / SDK 的 updateClip：`{type:'updateClip', data:{x,y,width,height}}`。
 * 四个字段齐全才算一次有效的裁剪设置；一个都没有（或 data 为 null）表示取消裁剪；只给一部分是非法消息
 */
export const updateClipMessageSchema = clipShapeInputSchema;
export type UpdateClipMessage = z.infer<typeof updateClipMessageSchema>;

/**
 * viewer / SDK 的 updateConfig：只放行会话配置里客户端能改的字段，其余字段不进配置。
 * remoteCursorCalibrated 虽然在这里放行，updateSessionConfig 对 client 来源会把它丢掉（只能由校准流程写入）
 */
export const sessionConfigInputSchema = z.object({
  fps: z.number().int().min(1).max(120).optional(),
  clip: clipShapeSchema.nullable().optional(),
  interactionMode: z.string().min(1).max(64).optional(),
  touchMode: z.enum(['touchpad', 'touch']).optional(),
  remoteCursor: z.boolean().optional(),
  remoteCursorPreview: z.boolean().optional(),
  remoteCursorCalibrated: z.boolean().optional(),
});
export type SessionConfigInput = z.infer<typeof sessionConfigInputSchema>;

// ---- 控制类 ----

/** 文件名：取 basename 后不能有路径分隔符、控制字符，长度 ≤ 255 */
export const uploadFilenameSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => {
    const base = value.split(/[\\/]/).pop() ?? '';
    return (
      base.length > 0 &&
      base.length <= 255 &&
      base !== '.' &&
      base !== '..' &&
      !hasControlChar(base) &&
      !base.includes('/') &&
      !base.includes('\\')
    );
  }, '文件名非法');

const base64Schema = z
  .string()
  .max(MAX_CHUNK_BASE64_LENGTH)
  .refine((value) => value.length % 4 === 0, 'chunk 不是合法的 base64')
  .refine((value) => !/[^A-Za-z0-9+/=]/.test(value), 'chunk 不是合法的 base64')
  .refine((value) => !/=[^=]|===/.test(value), 'chunk 不是合法的 base64');

function hasControlChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export const fileUploadStartSchema = z
  .object({
    filename: uploadFilenameSchema,
    size: z.number().int().min(0).max(MAX_UPLOAD_SIZE),
    // 每个分片至少 1 字节，所以分片数不能超过文件大小（空文件占 1 个分片）
    totalChunks: z.number().int().min(1).max(MAX_TOTAL_CHUNKS),
  })
  .refine((v) => v.totalChunks <= Math.max(v.size, 1), {
    message: 'totalChunks 与 size 不自洽',
    path: ['totalChunks'],
  });
export type FileUploadStartInput = z.infer<typeof fileUploadStartSchema>;

export const fileUploadChunkSchema = z.object({
  chunkIndex: z
    .number()
    .int()
    .min(0)
    .max(MAX_TOTAL_CHUNKS - 1),
  chunk: base64Schema,
  isLast: z.boolean().optional(),
  filepath: z.string().max(4096).optional(),
  data: z.string().optional(),
});
export type FileUploadChunkInput = z.infer<typeof fileUploadChunkSchema>;

export const browsePathSchema = z.string().min(1).max(4096);
export const browseDirSchema = z.object({
  path: browsePathSchema.optional(),
  data: z.object({ path: browsePathSchema.optional() }).optional(),
});
export type BrowseDirMessage = z.infer<typeof browseDirSchema>;

export const fileInjectInBrowserSchema = z.object({
  filepath: z.string().min(1).max(4096),
  selector: selector.min(1),
  frameSelector: selector.optional(),
});
export type FileInjectInBrowserInput = z.infer<typeof fileInjectInBrowserSchema>;

export const injectFileSchema = z.object({
  fileId: safeFileIdSchema,
  selector: selector.optional(),
});
export type InjectFileMessage = z.infer<typeof injectFileSchema>;

// create 是 chrome-viewer / RemoteBrowserClient 新增的：`{type:'tab', action:'create'}` 新开一个标签页
export const TAB_ACTIONS = ['list', 'switch', 'close', 'create'] as const;
export const tabMessageSchema = z.object({
  action: z.enum(TAB_ACTIONS).optional(),
  // tabId 实际是标签页 URL，所以上限按 URL 算
  tabId: z.string().min(1).max(URL_MAX_LENGTH).optional(),
});
export type TabMessage = z.infer<typeof tabMessageSchema>;

export const NAVIGATE_ACTIONS = ['goBack', 'goForward', 'reload'] as const;
export const navigateUrlSchema = z
  .string()
  .min(1)
  .max(URL_MAX_LENGTH)
  .refine(isAllowedUrl, 'url 只支持 http/https/about:blank');
export const navigateMessageSchema = z.object({
  action: z.enum(NAVIGATE_ACTIONS).optional(),
  url: navigateUrlSchema.optional(),
});
export type NavigateMessage = z.infer<typeof navigateMessageSchema>;

export const pasteTextSchema = z.string().min(1).max(MAX_PASTE_TEXT_LENGTH);
/** 兼容两种格式：`{type:'paste',data:{text}}` 与旧客户端的顶层 `{type:'paste',text}` */
export const pasteMessageSchema = z.object({
  data: z.object({ text: z.string().max(MAX_PASTE_TEXT_LENGTH).optional() }).optional(),
  text: pasteTextSchema.optional(),
});
export type PasteMessage = z.infer<typeof pasteMessageSchema>;

export const inputMessageSchema = z.object({
  value: z.string().max(MAX_INPUT_VALUE_LENGTH).optional(),
  selector: selector.optional(),
  frameSelector: selector.optional(),
  replace: z.boolean().optional(),
});
export type InputMessage = z.infer<typeof inputMessageSchema>;

// ---- chrome-viewer / RemoteBrowserClient 用到的控制类消息 ----

const CURSOR_CALIBRATION_ACTIONS = ['start', 'cancel'] as const;

/** 远端光标校准。旧版 viewer 把 action 放在顶层，chrome-viewer 放在 data 里，两处都认 */
export const calibrateRemoteCursorSchema = z.object({
  action: z.enum(CURSOR_CALIBRATION_ACTIONS).optional(),
  data: z.object({ action: z.enum(CURSOR_CALIBRATION_ACTIONS).optional() }).optional(),
});
export type CalibrateRemoteCursorMessage = z.infer<typeof calibrateRemoteCursorSchema>;

/** 远端剪贴板：读取远端页面选中的内容（copy），或读完删掉选区（cut）。缺省 copy */
export const remoteClipboardSchema = z.object({
  mode: z.enum(['copy', 'cut']).optional(),
});
export type RemoteClipboardMessage = z.infer<typeof remoteClipboardSchema>;

/** 回应远端页面的 alert / confirm / prompt。dialogId 来自服务端的 remoteDialog 通知 */
export const dialogRespondSchema = z.object({
  dialogId: z.string().min(1).max(256),
  action: z.enum(['accept', 'dismiss']).optional(),
  promptText: z.string().max(MAX_INPUT_VALUE_LENGTH).optional(),
});
export type DialogRespondMessage = z.infer<typeof dialogRespondSchema>;

/** 远端页面弹出文件选择框后，把机器上的文件交给它。filePaths 是机器本地路径（来自 browseDir） */
export const fileChooserSelectSchema = z.object({
  filePaths: z.array(z.string().min(1).max(4096)).min(1).max(100),
  selector: selector.optional(),
  backendNodeId: z.number().int().min(0).optional(),
});
export type FileChooserSelectMessage = z.infer<typeof fileChooserSelectSchema>;

/** 设置远端页面的下拉框 / 颜色选择器的值 */
export const setFormControlSchema = z.object({
  selector: selector.min(1),
  value: z.string().min(1).max(MAX_INPUT_VALUE_LENGTH),
});
export type SetFormControlMessage = z.infer<typeof setFormControlSchema>;

export const PAGE_FIND_ACTIONS = ['start', 'next', 'prev', 'clear'] as const;
/** 页面内查找 */
export const pageFindSchema = z.object({
  action: z.enum(PAGE_FIND_ACTIONS).optional(),
  query: z.string().max(4096).optional(),
});
export type PageFindMessage = z.infer<typeof pageFindSchema>;

/** 读取远端浏览器已完成的下载的一段内容（分片拉取）。downloadId 来自 downloadUpdated 通知 */
export const downloadContentSchema = z.object({
  downloadId: z.string().min(1).max(256),
  offset: z.number().int().min(0).optional(),
  length: z
    .number()
    .int()
    .min(1)
    .max(1024 * 1024)
    .optional(),
});
export type DownloadContentMessage = z.infer<typeof downloadContentSchema>;

function isAllowedUrl(url: string): boolean {
  try {
    if (url === 'about:blank') return true;
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}
