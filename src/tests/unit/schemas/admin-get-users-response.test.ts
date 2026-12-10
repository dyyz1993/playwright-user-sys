import { describe, it, expect } from 'vitest';
import { adminGetUsersResponseSchema } from '../../../schemas/admin.schema.js';
import { zodToJsonSchema } from '../../../utils/json-schema.js';

/** GET /api/admin/users 响应 items 每项实际返回的 8 个字段（05 第 3.3 节 + B-02 补 has_api_key），按字母序排好 */
const ITEM_FIELDS = [
  'allow_cloud',
  'created_at',
  'credits',
  'email',
  'has_api_key',
  'id',
  'role',
  'status',
  'username',
];

/** 构造一个列表响应；api_key 是处理器不会返回的字段，用来证明 schema 不再放行任意字段 */
function listPayload(overrides: { createdAt?: unknown }) {
  return {
    success: true,
    data: {
      items: [
        {
          id: 1,
          username: 'alice',
          email: null,
          role: 'user',
          status: 'active',
          credits: 100,
          created_at: overrides.createdAt ?? '2026-12-08T00:00:00.000Z',
          has_api_key: true,
          allow_cloud: false,
          api_key: 'sk-should-not-be-in-list-response',
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    },
  };
}

/**
 * 旧实现是 items: z.array(z.record(z.unknown()))——接口文档里整项都是 unknown，
 * 前端按文档生成的类型完全不可用。收紧成具名字段后（05 第 3.3 节 + B-02 补 has_api_key + 云端浏览器池化调度补 allow_cloud）：
 * 生成的 JSON schema 是 additionalProperties: false 的具名 object，解析时剥掉多余字段。
 */
describe('adminGetUsersResponseSchema 收紧', () => {
  it('items 的 JSON schema 是具名字段的 object，不再是 additionalProperties 通配', () => {
    const jsonSchema = zodToJsonSchema(adminGetUsersResponseSchema) as {
      properties: {
        data: {
          properties: { items: { items: { properties: Record<string, unknown>; additionalProperties: unknown } } };
        };
      };
    };
    const itemSchema = jsonSchema.properties.data.properties.items.items;

    expect(itemSchema.additionalProperties).toBe(false);
    expect(Object.keys(itemSchema.properties).sort()).toEqual(ITEM_FIELDS);
  });

  it('解析时剥掉多余字段（如 api_key），只留具名字段', () => {
    const parsed = adminGetUsersResponseSchema.parse(listPayload({}));

    expect(Object.keys(parsed.data.items[0]).sort()).toEqual(ITEM_FIELDS);
    expect(parsed.data.items[0]).not.toHaveProperty('api_key');
  });

  it('email 没设置时是 null，如实声明为 nullable', () => {
    const parsed = adminGetUsersResponseSchema.parse(listPayload({}));

    expect(parsed.data.items[0].email).toBeNull();
  });

  it('created_at 只接受字符串（接口契约是 ISO 字符串，数字不是合法契约）', () => {
    expect(() => adminGetUsersResponseSchema.parse(listPayload({ createdAt: 1765152000000 }))).toThrow();
  });
});
