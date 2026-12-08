import { describe, expect, it } from 'vitest';
import {
  buildCreateUserBody,
  buildRechargeBody,
  calcOnlineRate,
  formatUpdatedAt,
  getStatsPollInterval,
  getUsageLevel,
  isSessionReconnectable,
} from '../utils';

describe('dashboard utils', () => {
  it('buildRechargeBody：备注为空或全空格时不含 reason 字段，否则去掉首尾空格', () => {
    const emptyBody = buildRechargeBody({ amount: 100, reason: '' });
    expect(emptyBody).toEqual({ amount: 100 });
    expect('reason' in emptyBody).toBe(false);

    const spacesBody = buildRechargeBody({ amount: 50, reason: '   \t  ' });
    expect(spacesBody).toEqual({ amount: 50 });
    expect('reason' in spacesBody).toBe(false);

    const withReason = buildRechargeBody({ amount: 50, reason: '  测试充值  ' });
    expect(withReason).toEqual({ amount: 50, reason: '测试充值' });
  });

  it('buildCreateUserBody：邮箱为空时不含 email 字段，密码保留原值', () => {
    const withoutEmail = buildCreateUserBody({
      username: '  alice  ',
      password: ' Pass1234 ',
      email: '   ',
      role: 'user',
      credits: 0,
    });
    expect(withoutEmail).toEqual({
      username: 'alice',
      password: ' Pass1234 ',
      role: 'user',
      credits: 0,
    });
    expect('email' in withoutEmail).toBe(false);

    const withEmail = buildCreateUserBody({
      username: 'bob',
      password: 'Password123',
      email: '  bob@example.com ',
      role: 'admin',
      credits: 200,
    });
    expect(withEmail).toEqual({
      username: 'bob',
      password: 'Password123',
      email: 'bob@example.com',
      role: 'admin',
      credits: 200,
    });
  });

  it('getUsageLevel：89.9 为 normal，90 及以上为 critical', () => {
    expect(getUsageLevel(0)).toBe('normal');
    expect(getUsageLevel(89.9)).toBe('normal');
    expect(getUsageLevel(90)).toBe('critical');
    expect(getUsageLevel(100)).toBe('critical');
  });

  it('getStatsPollInterval：有活跃会话 15000，无活跃会话或未返回 60000', () => {
    expect(getStatsPollInterval(2)).toBe(15_000);
    expect(getStatsPollInterval(1)).toBe(15_000);
    expect(getStatsPollInterval(0)).toBe(60_000);
    expect(getStatsPollInterval(undefined)).toBe(60_000);
  });

  it('isSessionReconnectable：只允许 created / connected / disconnected', () => {
    expect(isSessionReconnectable('created')).toBe(true);
    expect(isSessionReconnectable('connected')).toBe(true);
    expect(isSessionReconnectable('disconnected')).toBe(true);
    expect(isSessionReconnectable('completed')).toBe(false);
    expect(isSessionReconnectable('expired')).toBe(false);
    expect(isSessionReconnectable('error')).toBe(false);
  });

  it('calcOnlineRate：四舍五入百分比，总机器为 0 返回 null', () => {
    expect(calcOnlineRate(3, 4)).toBe(75);
    expect(calcOnlineRate(3, 5)).toBe(60);
    expect(calcOnlineRate(2, 4)).toBe(50);
    expect(calcOnlineRate(0, 0)).toBeNull();
  });

  it('formatUpdatedAt：0 返回「尚未加载」，有效时间戳返回「更新于 HH:mm:ss」', () => {
    expect(formatUpdatedAt(0)).toBe('尚未加载');
    const ts = new Date(2026, 11, 7, 10, 20, 31).getTime();
    expect(formatUpdatedAt(ts)).toBe('更新于 10:20:31');
  });
});
