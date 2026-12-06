import { describe, it, expect, vi } from 'vitest';

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// GrpcClient 构造函数会在 browserService 上注册的会话事件
const SESSION_EVENTS = [
  'sessionActivity',
  'sessionConnected',
  'sessionDisconnected',
  'sessionClosed',
  'sessionScreenshot',
] as const;

describe('machine/grpc 模块加载的副作用', () => {
  it('只加载 gRPC 模块时，不会向 browserService 注册任何会话事件监听器', async () => {
    // singleFork 下同进程里别的测试可能已经加载过这些模块，重置后重新加载
    vi.resetModules();

    // 与被测模块内部 `../browser.service.js` 的相对路径写法保持一致
    const grpcMod = await import('../../../machine/grpc/index.js');
    const browserMod = await import('../../../machine/browser.service.js');

    // 自检：相对路径与别名必须解析到同一个模块实例，否则下面的断言是假绿
    const grpcModAlias = await import('@machine/grpc/index.js');
    const browserModAlias = await import('@machine/browser.service.js');
    expect(grpcModAlias).toBe(grpcMod);
    expect(browserModAlias.browserService).toBe(browserMod.browserService);

    // 模块不应再导出未连接的冗余单例及其启动函数
    expect('grpcClient' in grpcMod).toBe(false);
    expect('startGrpcClient' in grpcMod).toBe(false);

    // 监听器只能由 MachineServer 里那个真正连接的实例注册
    for (const event of SESSION_EVENTS) {
      expect(browserMod.browserService.listenerCount(event)).toBe(0);
    }
  });

  it('每 new 一个 GrpcClient 只为每个会话事件增加一个监听器', async () => {
    vi.resetModules();

    const grpcMod = await import('../../../machine/grpc/index.js');
    const browserMod = await import('../../../machine/browser.service.js');
    const { GrpcClient, CONFIG } = grpcMod;

    for (const event of SESSION_EVENTS) {
      expect(browserMod.browserService.listenerCount(event)).toBe(0);
    }

    new GrpcClient(CONFIG);

    for (const event of SESSION_EVENTS) {
      expect(browserMod.browserService.listenerCount(event)).toBe(1);
    }
  });
});
