import { z } from 'zod';

/**
 * 允许透传给 Chromium 的启动参数（白名单，默认拒绝）。
 *
 * 这些参数会原样进入 machine 上 Chromium 的命令行，所以只放"只影响这一个浏览器实例的行为"的开关；
 * 能改调试端口、读写宿主路径、拉起子进程、关沙箱的一律不放行，例如
 * --remote-debugging-port / --remote-debugging-address / --user-data-dir / --disk-cache-dir /
 * --load-extension / --gpu-launcher / --renderer-cmd-prefix / --browser-subprocess-path / --no-sandbox。
 * 代理、UA、窗口大小走各自的专用字段，也不在这里放行。
 *
 * 新增参数：先确认它不碰宿主，再往 EXACT_ALLOWED / VALUE_RULES 里加，并补 browser-args.test.ts 的用例。
 */

export const MAX_BROWSER_ARGS = 20;
const MAX_ARG_LENGTH = 200;

/** 不带值、整字匹配的开关 */
const EXACT_ALLOWED = new Set<string>([
  // 站点隔离 / 同源策略（跨域 iframe、OOPIF 场景）
  '--site-per-process',
  '--disable-site-isolation-trials',
  '--disable-web-security',
  // 渲染与媒体
  '--disable-gpu',
  '--disable-software-rasterizer',
  '--mute-audio',
  '--disable-infobars',
  '--disable-hang-monitor',
  '--disable-ipc-flooding-protection',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  // 后台行为
  '--disable-background-networking',
  '--disable-default-apps',
  '--disable-sync',
  '--no-first-run',
  // 证书（自签名环境的调试）
  '--ignore-certificate-errors',
  // 禁用 JIT（安全研究场景）
  '--js-flags=--jitless',
]);

/** 带 `=值` 的开关：值必须整体匹配对应的正则 */
// Chrome 的 feature 名既有驼峰（IsolateOrigins）也有连字符（site-per-process）。
// `:参数` 一段里不能出现 `,` 和 `:`：它们同时是列表和参数的分隔符，字符类一旦带上它们，
// 同一段文本就有多种切法，匹配失败时正则引擎要枚举所有切法（指数回溯，一个 200 字符的参数就能卡死事件循环）
const FEATURE_LIST =
  /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*(?::[A-Za-z0-9_.-]+)?(?:,[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*(?::[A-Za-z0-9_.-]+)?)*$/;
const VALUE_RULES: ReadonlyArray<readonly [prefix: string, valuePattern: RegExp]> = [
  // --isolate-origins=https://a.com,https://*.b.com 或 *
  [
    '--isolate-origins=',
    /^(\*|https?:\/\/(\*\.)?[A-Za-z0-9.-]+(:\d{1,5})?)(,(https?:\/\/(\*\.)?[A-Za-z0-9.-]+(:\d{1,5})?))*$/,
  ],
  // --lang=zh-CN
  ['--lang=', /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/],
  // --disable-features=IsolateOrigins,site-per-process / --enable-features=A
  ['--disable-features=', FEATURE_LIST],
  ['--enable-features=', FEATURE_LIST],
  // --touch-events=enabled / --autoplay-policy=no-user-gesture-required
  ['--touch-events=', /^(enabled|disabled)$/],
  ['--autoplay-policy=', /^(no-user-gesture-required|document-user-activation-required|user-gesture-required)$/],
];

/** 单个参数是否在白名单内 */
export function isBrowserArgAllowed(arg: string): boolean {
  if (arg.length === 0 || arg.length > MAX_ARG_LENGTH || /\s/.test(arg)) return false;
  if (EXACT_ALLOWED.has(arg)) return true;
  return VALUE_RULES.some(([prefix, pattern]) => arg.startsWith(prefix) && pattern.test(arg.slice(prefix.length)));
}

/** 过滤出不支持的参数；返回空数组表示全部放行 */
export function rejectDisallowedBrowserArgs(args: readonly string[]): string[] {
  return args.filter((arg) => !isBrowserArgAllowed(arg));
}

/**
 * 工厂形式：每个调用拿到独立的 schema 实例。
 * createSessionRequestInputSchema 的 browserArgs 与别名 args 各需要一个实例——同一个实例
 * 在一个 schema 里出现两次时，zod-to-json-schema 默认策略会生成相对「当前 schema 根」的
 * $ref（#/properties/browserArgs），嵌进接口文档后失效，openapi-typescript 直接报错。
 */
export function createBrowserArgsSchema() {
  return z
    .array(z.string().min(1).max(MAX_ARG_LENGTH))
    .max(MAX_BROWSER_ARGS, `浏览器启动参数最多 ${MAX_BROWSER_ARGS} 个`)
    .superRefine((args, ctx) => {
      rejectDisallowedBrowserArgs(args).forEach((arg) => {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `不支持的浏览器启动参数: ${arg}（仅支持白名单内的参数）`,
          path: [args.indexOf(arg)],
        });
      });
    });
}

export const browserArgsSchema = createBrowserArgsSchema();
