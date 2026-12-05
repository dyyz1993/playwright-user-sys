import { describe, it, expect, beforeEach, vi } from 'vitest';
import { parseSessionOptions, parseSessionRowWithDates } from '../../../models/session/types.js';
import { SessionStatus } from '@shared/types/index.js';
import type { SessionRow } from '@shared/types/tables.js';

let mockTable: Record<string, ReturnType<typeof vi.fn>>;
const mockRaw = vi.fn((sql: string) => sql);
const dbFn = (tableOrMethod: string) => {
  if (tableOrMethod === 'operation_logs') return mockTable;
  if (tableOrMethod === 'webhook_events') return mockTable;
  return mockTable;
};
dbFn.raw = mockRaw;

vi.mock('../../../config/database.js', () => ({
  db: dbFn,
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

const baseRow: SessionRow = {
  id: 'session-1',
  user_id: 1,
  machine_id: 'machine-1',
  port: 9222,
  status: SessionStatus.CREATED,
  options: null,
  start_time: '2026-01-01T00:00:00.000Z',
  end_time: null,
  disconnected_at: null,
  duration: 0,
  credits_used: 0,
  screenshot_url: null,
  last_activity: null,
  error_message: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

function sessionRow(options: unknown): SessionRow {
  return { ...baseRow, options } as unknown as SessionRow;
}

describe('session.options 列 —— sessionOptionsSchema 归一', () => {
  it('合法 JSON：解析成对象', () => {
    const result = parseSessionOptions(
      sessionRow(JSON.stringify({ userAgent: 'test-agent', viewport: { width: 1280, height: 720 } }))
    );
    expect(result.options).toEqual({ userAgent: 'test-agent', viewport: { width: 1280, height: 720 } });
  });

  it('列里已经是对象（驱动帮忙解析过）：同样通过', () => {
    const result = parseSessionRowWithDates(sessionRow({ proxy: 'http://127.0.0.1:8080' }));
    expect(result.options).toEqual({ proxy: 'http://127.0.0.1:8080' });
  });

  it('列为 null：options 是 null', () => {
    expect(parseSessionOptions(sessionRow(null)).options).toBeNull();
  });

  it('非法 JSON：options 是 null（和原来一致）', () => {
    expect(parseSessionOptions(sessionRow('{invalid json')).options).toBeNull();
    expect(parseSessionRowWithDates(sessionRow('{bad')).options).toBeNull();
  });

  describe('session.options 列 —— 过 sessionOptionsSchema，但不破坏历史数据', () => {
    // 已知坏样本：合法 JSON 但根本不是对象
    it.each([
      ['数组', '[1,2,3]'],
      ['数字', '42'],
      ['字符串', '"hello"'],
      ['null 字面量', 'null'],
    ])('合法 JSON 但不是对象（%s）：options 是 null', (_label, raw) => {
      expect(parseSessionOptions(sessionRow(raw)).options).toBeNull();
    });

    // 已知坏样本：是对象，但已知字段的取值不合当前 schema。读库不能把数据变成 null，原样返回并告警
    it.each([
      ['字段类型不对', { viewport: 'large' }],
      ['嵌套结构不对', { storageState: { cookies: 'nope' } }],
    ])('是对象但字段不合规（%s）：原样返回 + warn', (_label, value) => {
      const result = parseSessionOptions(sessionRow(JSON.stringify(value)));
      expect(result.options).toEqual(value);
      expect(mockLogger.warn).toHaveBeenCalled();
    });

    it('不认识的字段原样保留（历史行里可能有旧版本写入的字段）', () => {
      const legacy = { headless: true, userDataDir: '/old/path', userAgent: 'UA' };
      const result = parseSessionOptions(sessionRow(JSON.stringify(legacy)));
      expect(result.options).toEqual(legacy);
    });
  });

  it('其它列不受影响', () => {
    const result = parseSessionOptions(sessionRow(JSON.stringify([])));
    expect(result.id).toBe('session-1');
    expect(result.start_time?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(result.options).toBeNull();
  });
});

describe('operation_logs.details 列 —— 归一成对象', () => {
  let OperationLogModel: typeof import('../../../models/operation-log.model.js').OperationLogModel;
  const ROW = {
    id: 1,
    admin_id: 1,
    action: 'user.update',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };

  function mockFindById(row: Record<string, unknown>) {
    mockTable = {
      where: vi.fn().mockReturnValue({ first: vi.fn().mockResolvedValue(row) }),
    };
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ OperationLogModel } = await import('../../../models/operation-log.model.js'));
  });

  it('合法 JSON 对象：原样返回', async () => {
    mockFindById({ ...ROW, details: '{"username":"newuser"}' });
    const found = await OperationLogModel.findById(1);
    expect(found?.details).toEqual({ username: 'newuser' });
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('列里已经是对象：原样返回', async () => {
    mockFindById({ ...ROW, details: { username: 'newuser' } });
    const found = await OperationLogModel.findById(1);
    expect(found?.details).toEqual({ username: 'newuser' });
  });

  it('列为 null：details 是 null', async () => {
    mockFindById({ ...ROW, details: null });
    const found = await OperationLogModel.findById(1);
    expect(found?.details).toBeNull();
  });

  it('非法 JSON：回退成 { error, raw }（行为不变）', async () => {
    mockFindById({ ...ROW, details: '{broken json' });
    const found = await OperationLogModel.findById(1);
    expect(found?.details).toEqual({ error: '无法解析的数据', raw: '{broken json' });
    expect(mockLogger.error).toHaveBeenCalled();
  });

  it.each([
    ['数组', '[{"a":1}]'],
    ['数字', '123'],
    ['字符串', '"plain text"'],
    ['null 字面量', 'null'],
  ])('合法 JSON 但不是对象（%s）：同样回退成 { error, raw }', async (_label, raw) => {
    mockFindById({ ...ROW, details: raw });
    const found = await OperationLogModel.findById(1);
    expect(found?.details).toEqual({ error: '无法解析的数据', raw });
  });

  it('列里直接是数组：同样回退成 { error, raw }', async () => {
    mockFindById({ ...ROW, details: [{ a: 1 }] });
    const found = await OperationLogModel.findById(1);
    expect(found?.details).toEqual({ error: '无法解析的数据', raw: [{ a: 1 }] });
  });
});

describe('webhook_events.payload 列 —— 归一成对象', () => {
  let WebhookEventModel: typeof import('../../../models/webhook-event.model.js').WebhookEventModel;

  function mockFindById(row: Record<string, unknown>) {
    mockTable = {
      where: vi.fn().mockReturnValue({ first: vi.fn().mockResolvedValue(row) }),
    };
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ WebhookEventModel } = await import('../../../models/webhook-event.model.js'));
  });

  it('合法 JSON 对象：原样返回', async () => {
    mockFindById({ id: 1, payload: '{"session_id":"s-1"}' });
    const found = await WebhookEventModel.findById(1);
    expect(found?.payload).toEqual({ session_id: 's-1' });
  });

  it('非法 JSON：回退成 { raw } 并 warn（行为不变）', async () => {
    mockFindById({ id: 1, payload: '{not-valid-json!!!' });
    const found = await WebhookEventModel.findById(1);
    expect(found?.payload).toEqual({ raw: '{not-valid-json!!!' });
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  it.each([
    ['数组', '[{"a":1}]'],
    ['数字', '42'],
    ['字符串', '"text"'],
    ['null 字面量', 'null'],
    ['布尔', 'true'],
  ])('合法 JSON 但不是对象（%s）：回退成 { raw } 并 warn', async (_label, raw) => {
    mockFindById({ id: 1, payload: raw });
    const found = await WebhookEventModel.findById(1);
    expect(found?.payload).toEqual({ raw });
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  it('列为 undefined / null：回退成 { raw }（JSON.parse 失败路径）', async () => {
    mockFindById({ id: 1, payload: undefined });
    expect((await WebhookEventModel.findById(1))?.payload).toEqual({ raw: undefined });

    mockFindById({ id: 2, payload: null });
    expect((await WebhookEventModel.findById(2))?.payload).toEqual({ raw: null });
  });
});
