import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import consoleAuthRoutes from './auth.routes.js';
import consoleConfigRoutes from './config.routes.js';
import consoleCreditsRoutes from './credits.routes.js';
import consoleMachineRoutes from './machines.routes.js';
import consoleSessionRoutes from './sessions.routes.js';

const consoleApiRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  await fastify.register(consoleAuthRoutes);
  await fastify.register(consoleConfigRoutes);
  await fastify.register(consoleCreditsRoutes);
  await fastify.register(consoleMachineRoutes);
  await fastify.register(consoleSessionRoutes);
};

export default consoleApiRoutes;
