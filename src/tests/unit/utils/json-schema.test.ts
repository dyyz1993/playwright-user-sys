import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { zodToJsonSchema } from '../../../utils/json-schema.js';

/** 递归收集 JSON Schema 输出里所有 `$ref` 的值（无引用时应为空数组） */
function collectRefValues(value: unknown): string[] {
  const refs: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        if (key === '$ref' && typeof child === 'string') refs.push(child);
        else walk(child);
      }
    }
  };
  walk(value);
  return refs;
}

/**
 * 接口文档会把路由的响应 schema 嵌进整个文档，同一个 schema 实例被多处复用时，
 * 原库默认策略会生成相对「当前 schema 根」的 $ref，嵌进去之后全部失效。
 * 统一出口必须固定 `$refStrategy: 'none'` 全部内联。
 */
describe('zodToJsonSchema 统一出口', () => {
  it('复用的 schema 实例内联生成，输出里没有 $ref 与 $defs', () => {
    const timestampSchema = z.object({ created_at: z.string() });
    const listSchema = z.object({
      data: z.array(z.object({ start_time: timestampSchema, end_time: timestampSchema })),
    });

    const result = zodToJsonSchema(listSchema);

    expect(collectRefValues(result)).toEqual([]);
    expect(result).not.toHaveProperty('$defs');
    expect(result).toHaveProperty('type', 'object');
  });

  it('复用 schema 的多个展开位置结构一致（旧实现会把第二个位置变成 $ref）', () => {
    const timestampSchema = z.object({ created_at: z.string() });
    const listSchema = z.object({
      data: z.array(z.object({ start_time: timestampSchema, end_time: timestampSchema })),
    });

    const result = zodToJsonSchema(listSchema) as {
      properties: {
        data: { items: { properties: { start_time: object; end_time: object } } };
      };
    };

    expect(result.properties.data.items.properties.start_time).toEqual(
      result.properties.data.items.properties.end_time
    );
    expect(result.properties.data.items.properties.start_time).toMatchObject({
      type: 'object',
      properties: { created_at: { type: 'string' } },
    });
  });

  it('调用方传入的 $refStrategy 被覆盖为 none，内联行为不可被改回', () => {
    const timestampSchema = z.object({ created_at: z.string() });
    const listSchema = z.object({
      data: z.array(z.object({ start_time: timestampSchema, end_time: timestampSchema })),
    });

    const result = zodToJsonSchema(listSchema, { $refStrategy: 'seen' });

    expect(collectRefValues(result)).toEqual([]);
  });
});
