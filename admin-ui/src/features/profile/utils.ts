import { CREDIT_SIGN, QUICK_START_TEMPLATES } from './constants';
import type { QuickStartSnippets } from './types';

/** managerUrl 一定是不带协议的 host[:port]（后端保证，Z-9）；origin 传 absoluteUrl('')（@/lib/utils）；为 null 时用当前站点的 origin，协议跟当前页面 */
export function buildManagerBaseUrl(managerUrl: string | null, origin: string): string {
  const parsed = new URL(origin);
  if (!managerUrl) return parsed.origin;
  return `${parsed.protocol}//${managerUrl}`;
}

export function buildWsUrl(managerUrl: string | null, origin: string): string {
  return `${buildManagerBaseUrl(managerUrl, origin).replace(/^http/i, 'ws')}/ws/connect`;
}

export function getCreditSign(action: string): '+' | '-' | '' {
  return Object.hasOwn(CREDIT_SIGN, action) ? CREDIT_SIGN[action] : '';
}

/** 快速开始的三个标签：把模板里的 <管理端地址> 换成真实值。Key 在模板里写死为 YOUR_API_KEY，这个函数不接收真实 Key */
export function buildQuickStartSnippets(baseUrl: string): QuickStartSnippets {
  const fill = (tpl: string) => tpl.replaceAll('<管理端地址>', baseUrl);
  const t = QUICK_START_TEMPLATES;
  return { node: fill(t.node), python: fill(t.python), curl: fill(t.curl) };
}

/** 隐藏 API Key 时显示前 4 位 + … + 后 4 位 */
export function maskProfileApiKey(key: string): string {
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}
