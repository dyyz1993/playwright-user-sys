/**
 * 管理端接口不回传登录态（2026-12-08 热修定的规矩）：
 * options.storageState / cookies / localStorage 是明文的登录凭据，管理后台的页面和接口都用不到它们。
 * 所有把 Session 行当响应返回的管理端读接口（admin-session.service 的列表 / 用户会话 / 详情、
 * GET /api/machines/:id/sessions、GET /api/sessions/admin/all）都要过一遍 redactLoginState。
 * 机器端要真值，走 SessionModel 直读，不经这些读接口。
 */
export const LOGIN_STATE_OPTION_KEYS = ['storageState', 'cookies', 'localStorage'] as const;

export function redactLoginState<T extends { options?: unknown }>(session: T): T {
  if (!session.options || typeof session.options !== 'object') return session;
  const options = { ...(session.options as Record<string, unknown>) };
  for (const key of LOGIN_STATE_OPTION_KEYS) delete options[key];
  return { ...session, options };
}
