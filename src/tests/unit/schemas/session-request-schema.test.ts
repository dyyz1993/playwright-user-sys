import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { createSessionRequestSchema } from '../../../schemas/session.schema.js';
import { zodToRequestSchema, zodToResponseSchema } from '../../../schemas/route-schema.js';

/**
 * POST /api/sessions 请求体的新增字段与安全约束（issue #65 / #66）。
 * 路由层（Ajv）只认 zodToJsonSchema 能表达的部分，内容约束靠这里的 Zod parse。
 */
describe('createSessionRequestSchema —— 新增字段', () => {
  it('proxyBypass 原样带出', () => {
    const parsed = createSessionRequestSchema.parse({ proxyBypass: 'api.ipify.org,localhost' });
    expect(parsed.proxyBypass).toBe('api.ipify.org,localhost');
  });

  it('proxyBypass 不能是空串', () => {
    expect(createSessionRequestSchema.safeParse({ proxyBypass: '' }).success).toBe(false);
  });

  it('timezone 接受合法的 IANA 时区名，拒绝编造的时区', () => {
    expect(createSessionRequestSchema.parse({ timezone: 'Asia/Shanghai' }).timezone).toBe('Asia/Shanghai');
    expect(createSessionRequestSchema.parse({ timezone: 'UTC' }).timezone).toBe('UTC');
    for (const bad of ['Mars/Olympus', 'Beijing Time', 'GMT+8']) {
      const result = createSessionRequestSchema.safeParse({ timezone: bad });
      expect(result.success, bad).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('无效的时区');
      }
    }
    // 空串同样拒绝
    expect(createSessionRequestSchema.safeParse({ timezone: '' }).success).toBe(false);
  });

  it('browserArgs 接受白名单内的参数', () => {
    const parsed = createSessionRequestSchema.parse({
      browserArgs: ['--site-per-process', '--isolate-origins=*', '--lang=zh-CN'],
    });
    expect(parsed.browserArgs).toEqual(['--site-per-process', '--isolate-origins=*', '--lang=zh-CN']);
  });

  it.each([
    ['--remote-debugging-port=9222'],
    ['--user-data-dir=/app'],
    ['--no-sandbox'],
    ['--gpu-launcher=/bin/sh -c'],
    ['--proxy-server=http://evil:3128'],
  ])('browserArgs 拒绝白名单外的参数 %s', (arg) => {
    const result = createSessionRequestSchema.safeParse({ browserArgs: [arg] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toContain('不支持的浏览器启动参数');
    }
  });

  it('viewport 必须是正整数且有上限', () => {
    expect(createSessionRequestSchema.safeParse({ viewport: { width: 1280, height: 720 } }).success).toBe(true);
    expect(createSessionRequestSchema.safeParse({ viewport: { width: 0, height: 720 } }).success).toBe(false);
    expect(createSessionRequestSchema.safeParse({ viewport: { width: 12.5, height: 720 } }).success).toBe(false);
    expect(createSessionRequestSchema.safeParse({ viewport: { width: 99999, height: 720 } }).success).toBe(false);
  });
});

describe('createSessionRequestSchema —— 路由 JSON Schema 的形态', () => {
  type JsonSchema = { additionalProperties?: boolean; properties?: Record<string, JsonSchema>; items?: JsonSchema };

  it('请求侧：顶层 strict（additionalProperties: false），嵌套的 viewport / storageState 保持宽松', () => {
    // 路由 schema 就是这份 JSON Schema：顶层带 false 才会让 Fastify 拒绝未知字段，
    // 嵌套对象不带 false，Puppeteer / Playwright 导出里的 priority 等字段才不会被拒
    const jsonSchema = zodToRequestSchema(createSessionRequestSchema) as JsonSchema;
    expect(jsonSchema.additionalProperties).toBe(false);

    const storageState = jsonSchema.properties?.storageState;
    expect(storageState?.additionalProperties).not.toBe(false);
    expect(storageState?.properties?.cookies?.items?.additionalProperties).not.toBe(false);
    expect(jsonSchema.properties?.viewport?.additionalProperties).not.toBe(false);
  });

  it('已知坏样本：直接调 zodToJsonSchema（不经 zodToRequestSchema）时，非 strict 的嵌套对象也会变成 false', () => {
    // zod-to-json-schema 的默认策略是"所有对象都 additionalProperties: false"，
    // 这就是为什么路由里不能直接用它转请求 schema
    const raw = zodToJsonSchema(createSessionRequestSchema) as JsonSchema;
    expect(raw.properties?.storageState?.additionalProperties).toBe(false);
  });

  it('响应侧（zodToResponseSchema）保持 additionalProperties: false：序列化时按 schema 过滤字段', () => {
    const raw = zodToResponseSchema(z.object({ id: z.string(), nested: z.object({ a: z.string() }) })) as JsonSchema;
    expect(raw.additionalProperties).toBe(false);
    expect(raw.properties?.nested?.additionalProperties).toBe(false);
  });

  it('默认（非 strict）对象经 zodToRequestSchema 后允许未知字段，交给 controller 里的 Zod 处理', () => {
    const schema = z.object({ page: z.string().optional() });
    expect((zodToRequestSchema(schema) as JsonSchema).additionalProperties).toBe(true);
    expect((zodToRequestSchema(schema.strict()) as JsonSchema).additionalProperties).toBe(false);
  });

  it('新字段都能在生成的 JSON Schema 里看到（文档和路由校验与 Zod 是同一份来源）', () => {
    const text = JSON.stringify(zodToJsonSchema(createSessionRequestSchema));
    for (const field of ['proxyBypass', 'timezone', 'browserArgs']) {
      expect(text, field).toContain(`"${field}"`);
    }
    expect(text).not.toContain('userDataDir');
  });

  it('未知字段会以 unrecognized_keys 报出来，而不是被吞掉', () => {
    const result = createSessionRequestSchema.safeParse({ totallyBogusField: 1 });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues[0];
      expect(issue.code).toBe('unrecognized_keys');
      expect(issue.keys).toEqual(['totallyBogusField']);
    }
  });

  it('类型推导：新增字段出现在推断类型上', () => {
    const request: z.infer<typeof createSessionRequestSchema> = {
      proxyBypass: 'a.com',
      timezone: 'UTC',
      browserArgs: ['--mute-audio'],
    };
    expect(Object.keys(request).sort()).toEqual(['browserArgs', 'proxyBypass', 'timezone']);
  });
});
