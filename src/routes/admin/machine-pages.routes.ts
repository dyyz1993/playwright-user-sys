import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { adminMachinesPageQuerySchema, adminMachineIdParamSchema } from '../../schemas/admin-pages.schema.js';
import { redirectInvalidInput } from './invalid-input.js';
import { getMachinesPageData } from '../../controllers/admin/machines-page.controller.js';
import { getMachineDetailPageData } from '../../controllers/admin/machine-detail-page.controller.js';
import { getSafeErrorMessage } from '../../utils/response.js';
import { requireAdmin } from './require-admin.js';

export default async function adminMachinePageRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get(
    '/admin/machines',
    { onRequest: [fastify.verifyJWT] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        if (!requireAdmin(request, reply)) return reply.redirect('/admin');

        const query = adminMachinesPageQuerySchema.parse(request.query);
        const data = await getMachinesPageData(query);

        return reply.view('pages/machines', {
          title: '机器管理',
          subtitle: '管理实例机器',
          user: request.user,
          ...data,
          flash: request.flash,
        });
      } catch (error: unknown) {
        const redirected = redirectInvalidInput(request, reply, error, '/admin/machines');
        if (redirected) return redirected;
        request.log.error({ err: error }, '获取机器列表失败');
        request.flash('error', '获取机器列表失败: ' + getSafeErrorMessage(error));
        return reply.redirect('/admin');
      }
    }
  );

  fastify.get(
    '/admin/machines/:id',
    { onRequest: [fastify.verifyJWT] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        if (!requireAdmin(request, reply)) return reply.redirect('/admin');

        // 非法 id 必然查不到：按"机器不存在"处理
        const params = adminMachineIdParamSchema.safeParse(request.params);
        if (!params.success) {
          request.flash('error', '机器不存在');
          return reply.redirect('/admin/machines');
        }
        const data = await getMachineDetailPageData(params.data.id);

        if (!data) {
          request.flash('error', '机器不存在');
          return reply.redirect('/admin/machines');
        }

        return reply.view('pages/machine-detail', {
          title: `机器详情: ${data.machine.name}`,
          subtitle: '查看机器详细信息',
          user: request.user,
          ...data,
          flash: request.flash,
        });
      } catch (error: unknown) {
        request.log.error({ err: error }, '获取机器详情失败');
        request.flash('error', '获取机器详情失败: ' + getSafeErrorMessage(error));
        return reply.redirect('/admin/machines');
      }
    }
  );
}
