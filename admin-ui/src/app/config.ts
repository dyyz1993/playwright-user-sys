/** 单页应用的资源与路由前缀（带首尾斜杠），构建时由 Vite 注入 */
export const BASE_PATH = import.meta.env.BASE_URL;

/** router.state.location.pathname 带着前缀；应用内使用的路径要把前缀去掉 */
export function toAppPath(pathname: string): string {
  const base = BASE_PATH.replace(/\/+$/, '');
  if (!base || !pathname.startsWith(base)) return pathname;
  const rest = pathname.slice(base.length);
  return rest.startsWith('/') ? rest : `/${rest}`;
}
