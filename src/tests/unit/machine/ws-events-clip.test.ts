import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BrowserService } from '@machine/browser.service.js';

describe('updateSessionConfig - clip 校验', () => {
  const service = BrowserService.getInstance();
  const sessionId = 'clip-test-session';

  beforeEach(() => {
    service.setSession(sessionId, { config: {} } as Parameters<typeof service.setSession>[1]);
  });

  afterEach(() => {
    service.deleteSession(sessionId);
  });

  it('合法的 clip（坐标非负、宽高正数，均 ≤ 10000）会被应用并参与坐标换算', () => {
    expect(service.updateSessionConfig(sessionId, { clip: { x: 10, y: 20, width: 1280, height: 720 } })).toBe(true);
    expect(service.getSessionConfig(sessionId)?.clip).toEqual({ x: 10, y: 20, width: 1280, height: 720 });
    expect(service.getTransformedCoordinates(sessionId, 5, 5)).toEqual({ tx: 15, ty: 25 });
  });

  it.each([
    ['x 为负', { x: -1, y: 0, width: 10, height: 10 }],
    ['x 为 NaN', { x: NaN, y: 0, width: 10, height: 10 }],
    ['x 为字符串', { x: '1', y: 0, width: 10, height: 10 }],
    ['y 超过 10000', { x: 0, y: 10001, width: 10, height: 10 }],
    ['width 为 0', { x: 0, y: 0, width: 0, height: 10 }],
    ['height 超过 10000', { x: 0, y: 0, width: 10, height: 10001 }],
    ['缺字段', { x: 0, y: 0, width: 10 }],
  ])('非法 clip（%s）被忽略：不写入配置，其它字段照常更新', (_label, clip) => {
    expect(service.updateSessionConfig(sessionId, { clip, fps: 10 })).toBe(true);
    expect(service.getSessionConfig(sessionId)?.clip).toBeUndefined();
    expect(service.getSessionConfig(sessionId)?.fps).toBe(10);
    // 没有非法的偏移量，坐标原样返回
    expect(service.getTransformedCoordinates(sessionId, 5, 5)).toEqual({ tx: 5, ty: 5 });
  });

  it('只有非法 clip 时视为没有变化', () => {
    expect(service.updateSessionConfig(sessionId, { clip: { x: -1, y: 0, width: 1, height: 1 } })).toBe(false);
  });
});
