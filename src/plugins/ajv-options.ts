import type { FastifyServerOptions } from 'fastify';

/**
 * Fastify 默认的 Ajv 配置带 `removeAdditional: true`：路由 schema 里只要有 `additionalProperties: false`
 * （Zod 的 `.strict()` 对象经 zodToJsonSchema 转换后就是它），Ajv 就先把未知字段删掉再放行，
 * handler 里的 Zod 校验永远看不到这些字段，"严格模式"形同虚设（issue #66）。
 *
 * 关掉之后：`.strict()` 的 schema 对未知字段返回 400；默认（strip）的 schema 不声明
 * additionalProperties，行为与之前完全一致。生产应用和测试应用必须共用这一份配置。
 */
export const ajvOptions = {
  customOptions: {
    removeAdditional: false,
  },
} as const satisfies NonNullable<FastifyServerOptions['ajv']>;
