import { zodToJsonSchema as baseZodToJsonSchema } from 'zod-to-json-schema';
import type { Options, Targets } from 'zod-to-json-schema';
import type { z } from 'zod';

/**
 * 响应 schema 一律内联生成。
 * 原库默认的 'seen' 策略会让复用的 schema 产生相对「当前 schema 根」的 $ref（例如
 * '#/properties/data/properties/items/items/properties/start_time'），嵌进接口文档后全部失效。
 * 原库第二个参数还接受字符串（basePath 简写形式）；这里收窄为对象选项，
 * 并把 $refStrategy 固定为 none，调用方无法改回会产生失效 $ref 的策略。
 */
export function zodToJsonSchema<Target extends Targets = 'jsonSchema7'>(
  schema: z.ZodTypeAny,
  options?: Partial<Options<Target>>
) {
  return baseZodToJsonSchema(schema, { ...options, $refStrategy: 'none' });
}
