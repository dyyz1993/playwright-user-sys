import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockMachineModel = vi.hoisted(() => ({
  findById: vi.fn(),
  update: vi.fn().mockResolvedValue(undefined),
  incrementInstanceCount: vi.fn().mockResolvedValue(undefined),
  decrementInstanceCount: vi.fn().mockResolvedValue(undefined),
  syncInstanceCount: vi.fn().mockResolvedValue(false),
}));

vi.mock('../../../../models/machine.model.js', () => ({ MachineModel: mockMachineModel }));

const mockSessionModel = vi.hoisted(() => ({
  findById: vi.fn(),
  update: vi.fn().mockResolvedValue(undefined),
  markDisconnected: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../models/session/index.js', () => ({ SessionModel: mockSessionModel }));

vi.mock('../../../../models/user.model.js', () => ({ UserModel: { findById: vi.fn() } }));

const mockCreateWebhookEvent = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('../../../../utils/webhook.js', () => ({
  createWebhookEvent: (...args: unknown[]) => mockCreateWebhookEvent(...args),
}));

const mockUpdateMachineStatus = vi.hoisted(() => vi.fn());

vi.mock('../../../../services/memory-store.service.js', () => ({
  memoryStore: {
    updateMachineStatus: mockUpdateMachineStatus,
    // 心跳先写内存再落库（防数据库卡顿误判离线），与这里的断言无关
    touchMachineHeartbeat: vi.fn().mockReturnValue(true),
    getMachine: vi.fn().mockReturnValue(undefined),
  },
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));

vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import { ConnectionMessageHandler } from '../../../../services/machine-grpc/connection-message-handler.js';
import { SessionStatus } from '@shared/types/index.js';

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';

describe('ConnectionMessageHandler —— 非法消息 warn + 忽略', () => {
  let handler: ConnectionMessageHandler;
  let sendCloseBrowserCommand: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    sendCloseBrowserCommand = vi.fn();
    handler = new ConnectionMessageHandler({ sendCloseBrowserCommand } as unknown as ConstructorParameters<
      typeof ConnectionMessageHandler
    >[0]);
    mockMachineModel.findById.mockResolvedValue({
      id: 'machine-001',
      hostname: 'h',
      ip: '127.0.0.1',
      grpcPort: 50052,
      proxyPort: 8080,
      maxInstances: 10,
    });
    mockSessionModel.findById.mockResolvedValue({
      id: SESSION_ID,
      user_id: 1,
      status: SessionStatus.CONNECTED,
      duration: 0,
      credits_used: 0,
      start_time: new Date('2026-01-01T00:00:00Z'),
    });
  });

  /** 断言：被忽略 = 没有任何写库 / 发命令的副作用，并且打的是 warn 不是 error */
  async function expectIgnored(message: unknown, keyword: string) {
    await handler.handle('machine-001', message as never);

    expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining(keyword));
    expect(mockLogger.error).not.toHaveBeenCalled();
    expect(mockSessionModel.update).not.toHaveBeenCalled();
    expect(mockSessionModel.markDisconnected).not.toHaveBeenCalled();
    expect(mockMachineModel.update).not.toHaveBeenCalled();
    expect(mockUpdateMachineStatus).not.toHaveBeenCalled();
    expect(sendCloseBrowserCommand).not.toHaveBeenCalled();
    expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
  }

  describe('heartbeat', () => {
    const valid = {
      machine_id: 'machine-001',
      heartbeat: {
        timestamp: '1700000000000',
        cpu_usage: 45.5,
        memory_usage: 62.3,
        disk_usage: 55.1,
        active_sessions: 3,
      },
    };

    it('合法心跳：更新内存状态和机器表', async () => {
      await handler.handle('machine-001', valid as never);
      expect(mockUpdateMachineStatus).toHaveBeenCalledWith(
        expect.objectContaining({ cpu_usage: 45.5, active_sessions: 3 })
      );
      // 实例数不再随指标无条件覆盖，改为落库后用机器上报值单独校正
      expect(mockMachineModel.update).toHaveBeenCalledWith(
        'machine-001',
        expect.objectContaining({ cpuUsage: 45.5, memoryUsage: 62.3 })
      );
      expect(mockMachineModel.syncInstanceCount).toHaveBeenCalledWith('machine-001', 3);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it.each([
      ['cpu_usage 为负', { cpu_usage: -1 }],
      ['cpu_usage 为 NaN', { cpu_usage: NaN }],
      ['memory_usage 为 Infinity', { memory_usage: Infinity }],
      ['disk_usage 为负', { disk_usage: -0.5 }],
      ['active_sessions 为负', { active_sessions: -1 }],
      ['active_sessions 为字符串', { active_sessions: '3' }],
      ['cpu_usage 缺失', { cpu_usage: undefined }],
      ['timestamp 不是数字', { timestamp: 'abc' }],
      ['cpu_usage 超出上限', { cpu_usage: 1e6 + 1 }],
    ])('非法心跳（%s）被忽略', async (_label, override) => {
      await expectIgnored({ ...valid, heartbeat: { ...valid.heartbeat, ...override } }, '心跳');
    });
  });

  describe('session_status —— duration 直接进计费', () => {
    const valid = {
      machine_id: 'machine-001',
      session_status: { session_id: SESSION_ID, status: 'active', duration: 120 },
    };

    it('合法的 active 状态：写入 duration 和点数', async () => {
      mockSessionModel.findById.mockResolvedValue({
        id: SESSION_ID,
        user_id: 1,
        status: SessionStatus.CONNECTED,
        duration: 0,
        credits_used: 0,
        start_time: null,
      });
      await handler.handle('machine-001', valid as never);
      expect(mockSessionModel.update).toHaveBeenCalledWith(SESSION_ID, {
        duration: 120,
        credits_used: expect.any(Number),
      });
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it('合法的 closed 状态：扣费（实例计数由 markDisconnected 在事务内递减一次）', async () => {
      await handler.handle('machine-001', {
        ...valid,
        session_status: { session_id: SESSION_ID, status: 'closed', duration: 60 },
      } as never);
      expect(mockSessionModel.markDisconnected).toHaveBeenCalledWith(SESSION_ID, 60);
      // 以前这里还会再显式减一次，等于每个会话减了两次
      expect(mockMachineModel.decrementInstanceCount).not.toHaveBeenCalled();
    });

    it.each([
      ['负数', -1],
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['小数', 1.5],
      ['字符串 "abc"', 'abc'],
      ['null', null],
      ['超出合理范围', 1e9 + 1],
    ])('非法 duration（%s）被忽略，不写库不扣费', async (_label, duration) => {
      await expectIgnored(
        { ...valid, session_status: { session_id: SESSION_ID, status: 'active', duration } },
        '会话状态'
      );
    });

    it.each(['', 'ACTIVE', 'running', 'closed ', 'deleted'])('非法状态 %p 被忽略', async (status) => {
      await expectIgnored({ ...valid, session_status: { session_id: SESSION_ID, status, duration: 10 } }, '会话状态');
    });

    it.each(['', '../x', 'a b', 'x'.repeat(129)])('非法 session_id %p 被忽略', async (session_id) => {
      await expectIgnored({ ...valid, session_status: { session_id, status: 'active', duration: 10 } }, '会话状态');
    });

    it('duration 是字符串数字 "120" 时照常处理', async () => {
      mockSessionModel.findById.mockResolvedValue({
        id: SESSION_ID,
        user_id: 1,
        status: SessionStatus.CONNECTED,
        duration: 0,
        credits_used: 0,
        start_time: null,
      });
      await handler.handle('machine-001', {
        ...valid,
        session_status: { session_id: SESSION_ID, status: 'active', duration: '120' },
      } as never);
      expect(mockSessionModel.update).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({ duration: 120 }));
    });
  });

  describe('session_screenshot', () => {
    const valid = {
      machine_id: 'machine-001',
      session_screenshot: { session_id: SESSION_ID, screenshot_url: '/screenshots/a.jpeg' },
    };

    it('合法的相对路径：写入截图地址', async () => {
      await handler.handle('machine-001', valid as never);
      expect(mockSessionModel.update).toHaveBeenCalledWith(SESSION_ID, { screenshot_url: '/screenshots/a.jpeg' });
    });

    it('合法的 http(s) 地址：写入截图地址', async () => {
      await handler.handle('machine-001', {
        ...valid,
        session_screenshot: { session_id: SESSION_ID, screenshot_url: 'https://cdn.example.com/a.jpeg' },
      } as never);
      expect(mockSessionModel.update).toHaveBeenCalledWith(SESSION_ID, {
        screenshot_url: 'https://cdn.example.com/a.jpeg',
      });
    });

    it.each([
      ['空串', ''],
      ['javascript: 协议', 'javascript:alert(1)'],
      ['file 协议', 'file:///etc/passwd'],
      ['data 协议', 'data:text/html;base64,PHNjcmlwdD4='],
      ['协议相对地址', '//evil.example.com/a.jpeg'],
      ['相对路径不带前导斜杠', 'screenshots/a.jpeg'],
      ['超长', `https://example.com/${'a'.repeat(1024)}`],
    ])('非法地址（%s）被忽略', async (_label, screenshot_url) => {
      await expectIgnored({ ...valid, session_screenshot: { session_id: SESSION_ID, screenshot_url } }, '会话截图');
    });

    it('非法 session_id 被忽略', async () => {
      await expectIgnored(
        { ...valid, session_screenshot: { session_id: '../x', screenshot_url: '/screenshots/a.jpeg' } },
        '会话截图'
      );
    });
  });

  it('没有任何已知分支的消息仍然 warn', async () => {
    await handler.handle('machine-001', { machine_id: 'machine-001' } as never);
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('未知类型'));
  });

  it('message 为 null 时不会抛出（流不崩）', async () => {
    await expect(handler.handle('machine-001', null as never)).resolves.toBeUndefined();
    expect(mockLogger.error).toHaveBeenCalled();
  });
});
