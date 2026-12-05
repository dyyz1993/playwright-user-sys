import { zodToJsonSchema } from 'zod-to-json-schema';
import type { z } from 'zod';

/**
 * Zod → 路由 JSON Schema 的统一出口（Fastify 校验与 OpenAPI 文档共用同一份）。
 *
 * 背景（issue #66）：zod-to-json-schema 默认把所有对象——包括非 strict 的——都转成
 * `additionalProperties: false`；而 Fastify 默认的 Ajv 配置是 `removeAdditional: true`。
 * 两者叠加的后果是未知字段被悄悄删掉再放行，controller 里的 Zod 校验永远看不到它们。
 *
 * 现在的约定（配合 plugins/ajv-options.ts 的 `removeAdditional: false`）：
 * - 请求侧用 zodToRequestSchema：
 *     `.strict()` 对象     → additionalProperties: false → 未知字段 400
 *     默认 / passthrough   → additionalProperties: true  → 未知字段放行，由 controller 里的 Zod 决定去留
 * - 响应侧继续用 zodToResponseSchema（即原始的 zodToJsonSchema）：保持 additionalProperties: false，
 *   这样序列化时会按 schema 过滤字段——handler 多传的字段不会泄漏到响应里，这层保护不能丢。
 *
 * 路由里的 body / querystring / params / headers 一律走 zodToRequestSchema，不要直接调 zodToJsonSchema。
 */
export function zodToRequestSchema<T extends z.ZodTypeAny>(schema: T): Record<string, unknown> {
  return zodToJsonSchema(schema, { removeAdditionalStrategy: 'strict' }) as Record<string, unknown>;
}

/** 响应 schema：保持"按 schema 过滤字段"的行为 */
export function zodToResponseSchema<T extends z.ZodTypeAny>(schema: T): Record<string, unknown> {
  return zodToJsonSchema(schema) as Record<string, unknown>;
}
