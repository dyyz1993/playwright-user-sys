import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import consoleAuthRoutes from './auth.routes.js';

const consoleApiRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  await fastify.register(consoleAuthRoutes);
};

export default consoleApiRoutes;
