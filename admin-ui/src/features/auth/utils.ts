const LOGIN_PATH = '/login';

/** 登录后要回去的地址：只接受站内路径，防止被带到外站（开放重定向）；不合法返回 null */
export function safeReturnTo(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null;
  if (value.includes('\\') || value.includes(':')) return null;
  const path = value.split('?')[0]?.split('#')[0];
  if (path === LOGIN_PATH) return null;
  return value;
}

/** 第一版里普通用户能访问的页面只有个人资料，其余都是管理员页面 */
const USER_PATHS: ReadonlySet<string> = new Set(['/profile']);

function pathOf(target: string): string {
  return target.split('?')[0]?.split('#')[0] ?? '/';
}

/**
 * 登录后的去向：returnTo 合法、并且这个角色进得去，就回原处；否则管理员去仪表盘，普通用户去个人资料。
 * 普通用户带着指向管理页的 returnTo 时不去原处，免得一登录就落到 403。
 */
export function homePathFor(user: { role: string }, search: URLSearchParams): string {
  const fallback = user.role === 'admin' ? '/dashboard' : '/profile';
  const target = safeReturnTo(search.get('returnTo'));
  if (!target) return fallback;
  if (user.role !== 'admin' && !USER_PATHS.has(pathOf(target))) return fallback;
  return target;
}
