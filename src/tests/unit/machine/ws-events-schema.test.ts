import { describe, it, expect } from 'vitest';
import {
  wsEnvelopeSchema,
  mouseDataSchema,
  keyDataSchema,
  wrappedEventSchema,
  fileUploadStartSchema,
  fileUploadChunkSchema,
  browseDirSchema,
  fileInjectInBrowserSchema,
  injectFileSchema,
  tabMessageSchema,
  navigateMessageSchema,
  pasteMessageSchema,
  inputMessageSchema,
  clipShapeSchema,
  clipShapeInputSchema,
  MAX_UPLOAD_SIZE,
} from '../../../machine/schemas/ws-events.schema.js';
import { safeFileIdSchema, safeSessionIdSchema, isPathInsideRoots } from '../../../machine/schemas/file.schema.js';

/** 取自 public/browser-viewer/browser-viewer.js 实际发送的格式 */
const viewer = {
  mousemove: { type: 'event', event: { type: 'mousemove', data: { x: 100, y: 200 } } },
  wheel: { type: 'event', event: { type: 'wheel', data: { deltaX: -12, deltaY: 340 } } },
  mousedown: { type: 'event', event: { type: 'mousedown', data: { x: 1, y: 2, button: 0 } } },
  keydown: {
    type: 'event',
    event: { type: 'keydown', data: { key: 'c', code: 'KeyC', ctrlKey: true, shiftKey: false, altKey: false } },
  },
  input: {
    type: 'event',
    event: { type: 'input', data: { value: '你好', selector: '#kw', frameSelector: 'iframe', replace: true } },
  },
  paste: { type: 'paste', text: 'hello paste' },
  pasteStandard: { type: 'paste', data: { text: 'hello paste' } },
  tabList: { type: 'tab', action: 'list' },
  tabSwitch: { type: 'tab', action: 'switch', tabId: 'https://example.com/a' },
  navigate: { type: 'navigate', data: { url: 'https://www.baidu.com' } },
  navigateAction: { type: 'navigate', data: { action: 'goBack' } },
  injectFile: { type: 'injectFile', fileId: '1730000000000-abcdef-报告.pdf', selector: 'input[type="file"]' },
  browseDir: { type: 'browseDir', data: { path: '/tmp' } },
  fileList: { type: 'fileList' },
  init: { type: 'event', event: { type: 'init', data: {} } },
};

describe('ws-events schema - 信封', () => {
  it('接受 viewer 的每一种消息信封', () => {
    for (const message of Object.values(viewer)) {
      expect(wsEnvelopeSchema.safeParse(message).success).toBe(true);
    }
  });

  it.each([
    ['不是对象', 'hello'],
    ['数组', [1, 2]],
    ['null', null],
    ['缺 type', { data: { x: 1 } }],
    ['type 不是字符串', { type: 123 }],
    ['type 过长', { type: 'a'.repeat(65) }],
  ])('拒绝：%s', (_label, input) => {
    expect(wsEnvelopeSchema.safeParse(input).success).toBe(false);
  });
});

describe('ws-events schema - 热路径', () => {
  it('viewer 实际发出的每一种热路径消息，内层 data 都过得了对应的 schema', () => {
    // 这一步以前没有覆盖：browser-viewer.js 透传的是 MouseEvent.button 的数字，曾被只认字符串的 button 挡掉
    const hotSchemas = {
      mousemove: mouseDataSchema,
      wheel: mouseDataSchema,
      mousedown: mouseDataSchema,
      keydown: keyDataSchema,
    };
    for (const [name, schema] of Object.entries(hotSchemas)) {
      const message = viewer[name as keyof typeof viewer] as { event: { data: unknown } };
      expect(schema.safeParse(message.event.data).success, name).toBe(true);
    }
    for (const button of [0, 1, 2, 'left', 'middle', 'right']) {
      expect(mouseDataSchema.safeParse({ x: 1, y: 2, button }).success, `button=${button}`).toBe(true);
    }
    for (const button of [3, -1, 1.5, null, 'a'.repeat(33)]) {
      expect(mouseDataSchema.safeParse({ x: 1, y: 2, button }).success, `button=${String(button)}`).toBe(false);
    }
  });

  it('mousemove：接受坐标，拒绝字符串坐标 / NaN / 越界', () => {
    expect(mouseDataSchema.safeParse({ x: 100, y: 200 }).success).toBe(true);
    expect(mouseDataSchema.safeParse({ x: '100', y: 200 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ x: NaN, y: 200 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ x: Infinity, y: 200 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ x: 100001, y: 0 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ x: -100001, y: 0 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ x: -100000, y: 100000 }).success).toBe(true);
  });

  it('clickCount：整数 1..10', () => {
    expect(mouseDataSchema.safeParse({ clickCount: 1 }).success).toBe(true);
    expect(mouseDataSchema.safeParse({ clickCount: 10 }).success).toBe(true);
    expect(mouseDataSchema.safeParse({ clickCount: 0 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ clickCount: 11 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ clickCount: 1.5 }).success).toBe(false);
  });

  it('button：接受 MouseEvent.button 的数字 0/1/2（旧版 viewer 发的就是数字）和字符串按键名', () => {
    // 旧版 H5 viewer 直接把浏览器 MouseEvent.button 原样发过来，是数字
    expect(mouseDataSchema.safeParse({ x: 1, y: 2, button: 0 }).success).toBe(true);
    expect(mouseDataSchema.safeParse({ x: 1, y: 2, button: 1 }).success).toBe(true);
    expect(mouseDataSchema.safeParse({ x: 1, y: 2, button: 2 }).success).toBe(true);
    expect(mouseDataSchema.safeParse({ button: 'left' }).success).toBe(true);
    expect(mouseDataSchema.safeParse({ button: 'middle' }).success).toBe(true);
    expect(mouseDataSchema.safeParse({ button: 'right' }).success).toBe(true);

    expect(mouseDataSchema.safeParse({ button: -1 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ button: 3 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ button: 1.5 }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ button: null }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ button: true }).success).toBe(false);
    expect(mouseDataSchema.safeParse({ button: 'l'.repeat(33) }).success).toBe(false);
  });

  it('wheel：deltaX / deltaY 有限且在 ±100000 内', () => {
    const data = viewer.wheel.event.data;
    expect(mouseDataSchema.safeParse(data).success).toBe(true);
    expect(mouseDataSchema.safeParse({ deltaX: 100000, deltaY: -100000 }).success).toBe(true);
    expect(mouseDataSchema.safeParse({ deltaX: '10', deltaY: 1 }).success).toBe(false);
  });

  it('keydown：接受 viewer 的按键，拒绝超长 key / 非布尔修饰键', () => {
    expect(keyDataSchema.safeParse(viewer.keydown.event.data).success).toBe(true);
    expect(keyDataSchema.safeParse({ key: 'a'.repeat(64) }).success).toBe(true);
    expect(keyDataSchema.safeParse({ key: 'a'.repeat(65) }).success).toBe(false);
    expect(keyDataSchema.safeParse({ key: 'a', ctrlKey: 'yes' }).success).toBe(false);
    expect(keyDataSchema.safeParse({ key: 123 }).success).toBe(false);
  });

  it('event 包装的内层事件', () => {
    expect(wrappedEventSchema.safeParse(viewer.mousemove.event).success).toBe(true);
    expect(wrappedEventSchema.safeParse(viewer.init.event).success).toBe(true);
    expect(wrappedEventSchema.safeParse({ data: { x: 1 } }).success).toBe(false);
    expect(wrappedEventSchema.safeParse('mousemove').success).toBe(false);
  });

  it('input：value ≤ 20000，selector / frameSelector ≤ 2048', () => {
    expect(inputMessageSchema.safeParse(viewer.input.event.data).success).toBe(true);
    expect(inputMessageSchema.safeParse({ value: 'v'.repeat(20000) }).success).toBe(true);
    expect(inputMessageSchema.safeParse({ value: 'v'.repeat(20001) }).success).toBe(false);
    expect(inputMessageSchema.safeParse({ selector: '#a', value: 1 }).success).toBe(false);
    expect(inputMessageSchema.safeParse({ selector: 's'.repeat(2049) }).success).toBe(false);
    expect(inputMessageSchema.safeParse({ frameSelector: 'f'.repeat(2049) }).success).toBe(false);
  });

  it('updateClip：宽高正数 ≤ 10000，坐标非负', () => {
    expect(clipShapeInputSchema.safeParse({ x: 0, y: 10, width: 1280, height: 720 }).success).toBe(true);
    expect(clipShapeInputSchema.safeParse(null).success).toBe(false);
    expect(clipShapeInputSchema.safeParse({ width: 0 }).success).toBe(false);
    expect(clipShapeInputSchema.safeParse({ width: 10001 }).success).toBe(false);
    expect(clipShapeInputSchema.safeParse({ x: -1 }).success).toBe(false);
    expect(clipShapeInputSchema.safeParse({ x: NaN }).success).toBe(false);
    expect(clipShapeSchema.safeParse({ x: 1, y: 2, width: 3, height: 4 }).success).toBe(true);
    expect(clipShapeSchema.safeParse({ x: 1, y: 2, width: 3 }).success).toBe(false);
  });
});

describe('ws-events schema - 控制类', () => {
  it('fileUploadStart：接受正常文件，拒绝带路径分隔符 / 控制字符 / 超长的 filename', () => {
    expect(fileUploadStartSchema.safeParse({ filename: 'report.pdf', size: 1024, totalChunks: 1 }).success).toBe(true);
    expect(fileUploadStartSchema.safeParse({ filename: 'dir/report.pdf', size: 1024, totalChunks: 2 }).success).toBe(
      true
    );
    expect(fileUploadStartSchema.safeParse({ filename: '', size: 1, totalChunks: 1 }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ filename: 'dir/', size: 1, totalChunks: 1 }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ filename: '..', size: 1, totalChunks: 1 }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ filename: 'a\u0000b', size: 1, totalChunks: 1 }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ filename: 'n'.repeat(256), size: 1, totalChunks: 1 }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ filename: 'n'.repeat(255), size: 1, totalChunks: 1 }).success).toBe(true);
  });

  it('fileUploadStart：size 为 0..100MB 的整数，totalChunks 为 1..100000 且与 size 自洽', () => {
    const ok = { filename: 'a.bin', size: 3000, totalChunks: 3 };
    expect(fileUploadStartSchema.safeParse(ok).success).toBe(true);
    expect(fileUploadStartSchema.safeParse({ ...ok, size: 0, totalChunks: 1 }).success).toBe(true);
    expect(fileUploadStartSchema.safeParse({ ...ok, size: MAX_UPLOAD_SIZE, totalChunks: 100000 }).success).toBe(true);
    expect(fileUploadStartSchema.safeParse({ ...ok, size: MAX_UPLOAD_SIZE + 1 }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ ...ok, size: -1 }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ ...ok, size: 1.5 }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ ...ok, size: NaN }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ ...ok, totalChunks: 0 }).success).toBe(false);
    expect(fileUploadStartSchema.safeParse({ ...ok, totalChunks: 100001 }).success).toBe(false);
    // 2 字节最多 2 个分片
    expect(fileUploadStartSchema.safeParse({ ...ok, size: 2, totalChunks: 3 }).success).toBe(false);
  });

  it('fileUploadChunk：接受合法 base64，拒绝非法 base64 / 越界下标 / 非布尔 isLast', () => {
    const chunk = { chunkIndex: 0, chunk: Buffer.from('hello').toString('base64'), isLast: true };
    expect(fileUploadChunkSchema.safeParse(chunk).success).toBe(true);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, chunkIndex: 99999, chunk: '' }).success).toBe(true);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, chunk: 'aGVsbG8=' }).success).toBe(true);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, chunkIndex: 100000 }).success).toBe(false);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, chunkIndex: -1 }).success).toBe(false);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, chunkIndex: 1.5 }).success).toBe(false);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, chunk: 'not base64!' }).success).toBe(false);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, chunk: 'abc' }).success).toBe(false);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, chunk: 'a=bc' }).success).toBe(false);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, isLast: 'yes' }).success).toBe(false);
    expect(fileUploadChunkSchema.safeParse({ ...chunk, chunk: 123 }).success).toBe(false);
  });

  it('browseDir：path 可在顶层或 data 里，缺失/非字符串/超长都拒绝', () => {
    expect(browseDirSchema.safeParse(viewer.browseDir).success).toBe(true);
    expect(browseDirSchema.safeParse({ type: 'browseDir', path: '/tmp' }).success).toBe(true);
    expect(browseDirSchema.safeParse({ type: 'browseDir' }).success).toBe(true);
    expect(browseDirSchema.safeParse({ type: 'browseDir', data: { path: 123 } }).success).toBe(false);
    expect(browseDirSchema.safeParse({ type: 'browseDir', data: 'str' }).success).toBe(false);
    expect(browseDirSchema.safeParse({ type: 'browseDir', path: 'p'.repeat(4097) }).success).toBe(false);
  });

  it('fileInjectInBrowser：filepath / selector 必填且有长度上限', () => {
    const ok = { filepath: '/data/temp/s/a.pdf', selector: 'input[type="file"]', frameSelector: '#f' };
    expect(fileInjectInBrowserSchema.safeParse(ok).success).toBe(true);
    expect(fileInjectInBrowserSchema.safeParse({ ...ok, filepath: '' }).success).toBe(false);
    expect(fileInjectInBrowserSchema.safeParse({ ...ok, selector: '' }).success).toBe(false);
    expect(fileInjectInBrowserSchema.safeParse({ selector: 'input' }).success).toBe(false);
    expect(fileInjectInBrowserSchema.safeParse({ ...ok, selector: 's'.repeat(2049) }).success).toBe(false);
  });

  it('injectFile：fileId 只允许安全文件名', () => {
    expect(injectFileSchema.safeParse(viewer.injectFile).success).toBe(true);
    expect(injectFileSchema.safeParse({ type: 'injectFile', fileId: '..' }).success).toBe(false);
    expect(injectFileSchema.safeParse({ type: 'injectFile', fileId: '.' }).success).toBe(false);
    expect(injectFileSchema.safeParse({ type: 'injectFile', fileId: '../../etc/passwd' }).success).toBe(false);
    expect(injectFileSchema.safeParse({ type: 'injectFile', fileId: 'a/b' }).success).toBe(false);
    expect(injectFileSchema.safeParse({ type: 'injectFile', fileId: 'a\\b' }).success).toBe(false);
    expect(injectFileSchema.safeParse({ type: 'injectFile', fileId: 'a b' }).success).toBe(false);
    expect(injectFileSchema.safeParse({ type: 'injectFile', fileId: 'a\u0000b' }).success).toBe(false);
    expect(injectFileSchema.safeParse({ type: 'injectFile' }).success).toBe(false);
  });

  it('tab：action 只能是 list / switch / close，可从顶层或 data 取', () => {
    expect(tabMessageSchema.safeParse(viewer.tabList).success).toBe(true);
    expect(tabMessageSchema.safeParse(viewer.tabSwitch).success).toBe(true);
    expect(tabMessageSchema.safeParse({ type: 'tab', data: { action: 'close', tabId: 'https://a' } }).success).toBe(
      true
    );
    expect(tabMessageSchema.safeParse({ type: 'tab', action: 'explode' }).success).toBe(false);
    expect(tabMessageSchema.safeParse({ type: 'tab', tabId: 'u'.repeat(8193) }).success).toBe(false);
    expect(tabMessageSchema.safeParse({ type: 'tab', action: 'switch', tabId: 42 }).success).toBe(false);
  });

  it('navigate：只放行 http(s) 与 about:blank', () => {
    expect(navigateMessageSchema.safeParse(viewer.navigate.data).success).toBe(true);
    expect(navigateMessageSchema.safeParse(viewer.navigateAction.data).success).toBe(true);
    expect(navigateMessageSchema.safeParse({ url: 'about:blank' }).success).toBe(true);
    expect(navigateMessageSchema.safeParse({ url: 'http://example.com' }).success).toBe(true);
    expect(navigateMessageSchema.safeParse({ url: 'file:///etc/passwd' }).success).toBe(false);
    expect(navigateMessageSchema.safeParse({ url: 'javascript:alert(1)' }).success).toBe(false);
    expect(navigateMessageSchema.safeParse({ url: 'chrome://settings' }).success).toBe(false);
    expect(navigateMessageSchema.safeParse({ url: 'data:text/html,<script>1</script>' }).success).toBe(false);
    expect(navigateMessageSchema.safeParse({ url: 'not a url' }).success).toBe(false);
    expect(navigateMessageSchema.safeParse({ url: 123 }).success).toBe(false);
    expect(navigateMessageSchema.safeParse({ action: 'destroy' }).success).toBe(false);
    expect(navigateMessageSchema.safeParse({}).success).toBe(true);
  });

  it('paste：text ≤ 200000，兼容顶层与 data 两种格式', () => {
    expect(pasteMessageSchema.safeParse(viewer.paste).success).toBe(true);
    expect(pasteMessageSchema.safeParse(viewer.pasteStandard).success).toBe(true);
    expect(pasteMessageSchema.safeParse({ type: 'paste', text: 't'.repeat(200000) }).success).toBe(true);
    expect(pasteMessageSchema.safeParse({ type: 'paste', text: 't'.repeat(200001) }).success).toBe(false);
    expect(pasteMessageSchema.safeParse({ type: 'paste', data: { text: 1 } }).success).toBe(false);
    // 旧格式：data 缺失但 text 缺失/为空仍然合法信封，由 handlePaste 回原来的错误文案
    expect(pasteMessageSchema.safeParse({ type: 'paste' }).success).toBe(true);
  });
});

describe('file.schema - id 与路径', () => {
  it('sessionId：^[A-Za-z0-9_-]{1,128}$', () => {
    expect(safeSessionIdSchema.safeParse('550e8400-e29b-41d4-a716-446655440000').success).toBe(true);
    expect(safeSessionIdSchema.safeParse('session_1').success).toBe(true);
    for (const bad of ['../../etc', 'a/b', 'a b', '', 'a'.repeat(129), 'abc?x=1', 'a.b']) {
      expect(safeSessionIdSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('fileId：安全文件名，且不能是 . / ..', () => {
    expect(safeFileIdSchema.safeParse('1730000000000-1-报告.pdf').success).toBe(true);
    expect(safeFileIdSchema.safeParse('.hidden').success).toBe(true);
    expect(safeFileIdSchema.safeParse('.').success).toBe(false);
    expect(safeFileIdSchema.safeParse('..').success).toBe(false);
    expect(safeFileIdSchema.safeParse('../x').success).toBe(false);
    expect(safeFileIdSchema.safeParse('x\u0000').success).toBe(false);
    expect(safeFileIdSchema.safeParse('my file.pdf').success).toBe(false);
  });

  it('isPathInsideRoots：同前缀的兄弟目录不算在根目录内', () => {
    expect(isPathInsideRoots('/data/temp/s1/a.txt', ['/data/temp'])).toBe(true);
    expect(isPathInsideRoots('/data/temp', ['/data/temp'])).toBe(true);
    // 旧的 startsWith 判断会放行下面这个（已知坏样本）
    expect(isPathInsideRoots('/data/temp-evil/a.txt', ['/data/temp'])).toBe(false);
    expect(isPathInsideRoots('/data/temp/../secret', ['/data/temp'])).toBe(false);
  });
});
