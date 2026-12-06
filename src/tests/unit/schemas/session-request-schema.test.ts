import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  createSessionRequestInputSchema,
  createSessionRequestSchema,
  isInjectableMachineFilePath,
} from '../../../schemas/session.schema.js';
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

  // 已知坏样本：严格模式生效之前，调用方发的顶层 args 被静默丢弃（#65）；严格模式生效之后如果不收它，就是直接 400
  describe('args 是 browserArgs 的别名', () => {
    it('顶层 args 归一成 browserArgs，输出里不再带 args', () => {
      const parsed = createSessionRequestSchema.parse({
        viewport: { width: 800, height: 600 },
        args: ['--site-per-process'],
      });
      expect(parsed.browserArgs).toEqual(['--site-per-process']);
      expect(parsed.viewport).toEqual({ width: 800, height: 600 });
      expect(parsed).not.toHaveProperty('args');
    });

    it('args 和 browserArgs 同时传 → 400，不允许两个来源打架', () => {
      const result = createSessionRequestSchema.safeParse({
        args: ['--mute-audio'],
        browserArgs: ['--site-per-process'],
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toBe('args 和 browserArgs 只能传一个');
      }
    });

    it('args 走同一份白名单', () => {
      const result = createSessionRequestSchema.safeParse({ args: ['--no-sandbox'] });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('不支持的浏览器启动参数');
      }
    });

    it('两个都不传时输出里没有 browserArgs 键', () => {
      expect(createSessionRequestSchema.parse({ proxy: 'http://127.0.0.1:8080' })).toEqual({
        proxy: 'http://127.0.0.1:8080',
      });
    });
  });
});

describe('createSessionRequestSchema —— 路由 JSON Schema 的形态', () => {
  type JsonSchema = { additionalProperties?: boolean; properties?: Record<string, JsonSchema>; items?: JsonSchema };

  it('请求侧：顶层 strict（additionalProperties: false），嵌套的 viewport / storageState 保持宽松', () => {
    // 路由 schema 就是这份 JSON Schema：顶层带 false 才会让 Fastify 拒绝未知字段，
    // 嵌套对象不带 false，Puppeteer / Playwright 导出里的 priority 等字段才不会被拒
    const jsonSchema = zodToRequestSchema(createSessionRequestInputSchema) as JsonSchema;
    expect(jsonSchema.additionalProperties).toBe(false);

    const storageState = jsonSchema.properties?.storageState;
    expect(storageState?.additionalProperties).not.toBe(false);
    expect(storageState?.properties?.cookies?.items?.additionalProperties).not.toBe(false);
    expect(jsonSchema.properties?.viewport?.additionalProperties).not.toBe(false);
  });

  it('路由 schema 表达的是输入形态：带 transform 的 parse 版生成的和 InputSchema 的完全一样', () => {
    // zod-to-json-schema 不表达 transform，遇到它就取输入 schema。所以别名归一（args → browserArgs）
    // 放不进路由校验，只能在 controller 的 parse 里做；路由显式用 InputSchema，是为了让"校验的就是输入形态"一目了然。
    // 两者必须始终一致，否则会出现"路由放行的字段 controller 不认"
    const viaTransform = zodToRequestSchema(createSessionRequestSchema);
    const viaInput = zodToRequestSchema(createSessionRequestInputSchema);
    expect(viaTransform).toEqual(viaInput);

    // 路由层不替 controller 做归一：两个别名列在 JSON Schema 里，body 原样到达 controller
    expect(Object.keys((viaInput as JsonSchema).properties ?? {})).toEqual(
      expect.arrayContaining(['args', 'browserArgs'])
    );
  });

  it('已知坏样本：直接调 zodToJsonSchema（不经 zodToRequestSchema）时，非 strict 的嵌套对象也会变成 false', () => {
    // zod-to-json-schema 的默认策略是"所有对象都 additionalProperties: false"，
    // 这就是为什么路由里不能直接用它转请求 schema
    const raw = zodToJsonSchema(createSessionRequestInputSchema) as JsonSchema;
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
    const text = JSON.stringify(zodToJsonSchema(createSessionRequestInputSchema));
    for (const field of ['proxyBypass', 'timezone', 'browserArgs', 'args']) {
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

/**
 * 注入接口的 machineFilePath 形态检查（issue #106）。
 * machine 的上传目录跟随 DATA_DIR 之后，DATA_DIR 在工作目录之外时返回的是绝对路径，以前只认 `data/temp` 前缀会把它拒掉。
 */
describe('isInjectableMachineFilePath', () => {
  it('工作目录内的相对路径 data/temp/...：放行（改造前的唯一合法形态）', () => {
    expect(isInjectableMachineFilePath('data/temp/sess-1/a.txt')).toBe(true);
    expect(isInjectableMachineFilePath('data/temp/sess-1/sub/a.txt')).toBe(true);
    // 归一化之后就是 data/temp/a.txt（改造前也是先 normalize 再比）
    expect(isInjectableMachineFilePath('./data/temp/a.txt')).toBe(true);
  });

  it('DATA_DIR 在工作目录之外时的绝对路径：放行', () => {
    expect(isInjectableMachineFilePath('/var/lib/machine/temp/sess-1/a.txt')).toBe(true);
    expect(isInjectableMachineFilePath('/app/data/temp/sess-1/a.txt')).toBe(true);
  });

  // 已知坏样本：路径穿越、别的相对路径
  it.each([['../etc/passwd'], ['data/temp/../../etc/passwd'], ['data/temp-evil/a.txt'], ['etc/passwd'], ['']])(
    '%j：拒绝',
    (value) => {
      expect(isInjectableMachineFilePath(value)).toBe(false);
    }
  );
});
