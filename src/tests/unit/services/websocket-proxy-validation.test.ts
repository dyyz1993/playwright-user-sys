import { describe, it, expect } from 'vitest';
import { existingSessionQuerySchema, wsConnectQuerySchema } from '../../../services/websocket-proxy/validation.js';

describe('wsConnectQuerySchema（/ws/connect 新建会话的查询参数）', () => {
  it('sharedUserData 按字面量解析："false" / "0" 是 false（z.coerce.boolean() 会把它们当成 true）', () => {
    for (const raw of ['false', '0']) {
      const parsed = wsConnectQuerySchema.parse({ apiKey: 'k', sharedUserData: raw });
      expect(parsed.sharedUserData, raw).toBe(false);
    }
    for (const raw of ['true', '1']) {
      const parsed = wsConnectQuerySchema.parse({ apiKey: 'k', sharedUserData: raw });
      expect(parsed.sharedUserData, raw).toBe(true);
    }
    expect(wsConnectQuerySchema.parse({ apiKey: 'k' }).sharedUserData).toBeUndefined();
  });

  it('其它字符串值（比如 "FALSE"）一律拒绝，不再被悄悄当成 true', () => {
    expect(wsConnectQuerySchema.safeParse({ apiKey: 'k', sharedUserData: 'FALSE' }).success).toBe(false);
    expect(wsConnectQuerySchema.safeParse({ apiKey: 'k', sharedUserData: 'yes' }).success).toBe(false);
  });

  it('宽高从查询串转成数字，且必须是正整数', () => {
    const parsed = wsConnectQuerySchema.parse({ apiKey: 'k', width: '1280', height: '720' });
    expect(parsed).toMatchObject({ width: 1280, height: 720 });
    expect(wsConnectQuerySchema.safeParse({ apiKey: 'k', width: 'abc' }).success).toBe(false);
    expect(wsConnectQuerySchema.safeParse({ apiKey: 'k', width: '0' }).success).toBe(false);
    expect(wsConnectQuerySchema.safeParse({ apiKey: 'k', width: '12.5' }).success).toBe(false);
    expect(wsConnectQuerySchema.safeParse({ apiKey: 'k', height: '99999' }).success).toBe(false);
  });

  it('apiKey 必填；时区必须是合法的 IANA 时区名', () => {
    expect(wsConnectQuerySchema.safeParse({}).success).toBe(false);
    expect(wsConnectQuerySchema.safeParse({ apiKey: '' }).success).toBe(false);
    expect(wsConnectQuerySchema.safeParse({ apiKey: 'k', timezone: 'Asia/Shanghai' }).success).toBe(true);
    expect(wsConnectQuerySchema.safeParse({ apiKey: 'k', timezone: 'Mars/Olympus' }).success).toBe(false);
  });
});

describe('existingSessionQuerySchema（/ws/connect 重接已有会话）', () => {
  it('sessionId 必填，token 可选并原样带出', () => {
    expect(existingSessionQuerySchema.parse({ sessionId: 's1', token: 't' })).toEqual({ sessionId: 's1', token: 't' });
    expect(existingSessionQuerySchema.parse({ sessionId: 's1' })).toEqual({ sessionId: 's1' });
    expect(existingSessionQuerySchema.safeParse({ token: 't' }).success).toBe(false);
    expect(existingSessionQuerySchema.safeParse({ sessionId: '' }).success).toBe(false);
  });
});
