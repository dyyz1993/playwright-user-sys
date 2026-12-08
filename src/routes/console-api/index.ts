import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import consoleAuthRoutes from './auth.routes.js';
import consoleConfigRoutes from './config.routes.js';

const consoleApiRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  await fastify.register(consoleAuthRoutes);
  await fastify.register(consoleConfigRoutes);
};

export default consoleApiRoutes;
