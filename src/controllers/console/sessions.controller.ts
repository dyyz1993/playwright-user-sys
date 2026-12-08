import * as AdminSessionService from '../../services/admin-session.service.js';

/** 单条结束会话：只做编排，终态判断 / 通知机器 / 结算 / 回读都在 AdminSessionService.releaseOne 里 */
export async function releaseSession(sessionId: string) {
  return AdminSessionService.releaseOne(sessionId);
}
