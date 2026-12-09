import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { viewerQuerySchema } from '../../schemas/common.schema.js';

/**
 * 旧后台唯一保留的路由：/viewer 统一跳到 browser-viewer（旧 EJS 页面与登录路由已在 F-13 删除）。
 * 登录登出走 /api/auth/session（新后台），浏览器直接访问 /admin/* 时由新后台前端自己处理登录态。
 */
export default async function adminViewerRedirectRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/viewer', async (request: FastifyRequest, reply: FastifyReply) => {
    // sessionId 会决定 viewer 页面连到哪个会话：格式不对一律回管理后台首页（未登录时前端会带去登录页）
    const query = viewerQuerySchema.safeParse(request.query);
    if (!query.success || !query.data.sessionId) {
      return reply.redirect('/admin/');
    }

    // token 只负责原样带给 viewer 页面（由它那边的校验把关），这里不限定取值
    const rawToken = (request.query as { token?: unknown }).token;
    const token = typeof rawToken === 'string' && rawToken ? `&token=${encodeURIComponent(rawToken)}` : '';
    return reply.redirect(`/browser-viewer/index.html?sessionId=${encodeURIComponent(query.data.sessionId)}${token}`);
  });
}
