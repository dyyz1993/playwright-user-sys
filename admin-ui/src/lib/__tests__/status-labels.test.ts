import { describe, expect, it } from 'vitest';
import {
  creditTypeView,
  healthCheckView,
  machineHealthView,
  machineStatusView,
  roleView,
  sessionStatusView,
  userStatusView,
} from '../status-labels';

describe('sessionStatusView', () => {
  it('已知取值', () => {
    expect(sessionStatusView('created')).toEqual({ label: '创建中', tone: 'info' });
    expect(sessionStatusView('connected')).toEqual({ label: '进行中', tone: 'success' });
    expect(sessionStatusView('disconnected')).toEqual({ label: '已断开', tone: 'warning' });
    expect(sessionStatusView('expired')).toEqual({ label: '已过期', tone: 'neutral' });
    expect(sessionStatusView('completed')).toEqual({ label: '已完成', tone: 'neutral' });
    expect(sessionStatusView('error')).toEqual({ label: '异常', tone: 'error' });
  });

  it('未知取值显示原值 + 中性色', () => {
    expect(sessionStatusView('weird')).toEqual({ label: 'weird', tone: 'neutral' });
  });

  it('null / undefined → 占位符 + 中性色', () => {
    expect(sessionStatusView(null)).toEqual({ label: '—', tone: 'neutral' });
    expect(sessionStatusView(undefined)).toEqual({ label: '—', tone: 'neutral' });
  });
});

describe('machineStatusView', () => {
  it('已知取值', () => {
    expect(machineStatusView('online')).toEqual({ label: '在线', tone: 'success' });
    expect(machineStatusView('offline')).toEqual({ label: '离线', tone: 'neutral' });
    expect(machineStatusView('busy')).toEqual({ label: '繁忙', tone: 'warning' });
  });

  it('未知取值显示原值 + 中性色', () => {
    expect(machineStatusView('weird')).toEqual({ label: 'weird', tone: 'neutral' });
  });

  it('null → 占位符 + 中性色', () => {
    expect(machineStatusView(null)).toEqual({ label: '—', tone: 'neutral' });
  });
});

describe('machineHealthView', () => {
  it('已知取值', () => {
    expect(machineHealthView('healthy')).toEqual({ label: '健康', tone: 'success' });
    expect(machineHealthView('warning')).toEqual({ label: '警告', tone: 'warning' });
    expect(machineHealthView('offline')).toEqual({ label: '离线', tone: 'neutral' });
    expect(machineHealthView('unknown')).toEqual({ label: '未知', tone: 'neutral' });
  });

  it('未知取值显示原值 + 中性色', () => {
    expect(machineHealthView('weird')).toEqual({ label: 'weird', tone: 'neutral' });
  });

  it('null → 占位符 + 中性色', () => {
    expect(machineHealthView(null)).toEqual({ label: '—', tone: 'neutral' });
  });
});

describe('userStatusView', () => {
  it('已知取值', () => {
    expect(userStatusView('active')).toEqual({ label: '正常', tone: 'success' });
    expect(userStatusView('inactive')).toEqual({ label: '已停用', tone: 'warning' });
    expect(userStatusView('suspended')).toEqual({ label: '已封禁', tone: 'error' });
  });

  it('未知取值显示原值 + 中性色', () => {
    expect(userStatusView('weird')).toEqual({ label: 'weird', tone: 'neutral' });
  });

  it('null → 占位符 + 中性色', () => {
    expect(userStatusView(null)).toEqual({ label: '—', tone: 'neutral' });
  });
});

describe('roleView', () => {
  it('已知取值', () => {
    expect(roleView('admin')).toEqual({ label: '管理员', tone: 'info' });
    expect(roleView('user')).toEqual({ label: '普通用户', tone: 'neutral' });
  });

  it('未知取值显示原值 + 中性色', () => {
    expect(roleView('weird')).toEqual({ label: 'weird', tone: 'neutral' });
  });

  it('null → 占位符 + 中性色', () => {
    expect(roleView(null)).toEqual({ label: '—', tone: 'neutral' });
  });
});

describe('creditTypeView', () => {
  it('已知取值', () => {
    expect(creditTypeView('recharge')).toEqual({ label: '充值', tone: 'success' });
    expect(creditTypeView('use')).toEqual({ label: '消耗', tone: 'neutral' });
    expect(creditTypeView('refund')).toEqual({ label: '退还', tone: 'info' });
  });

  it('未知取值显示原值 + 中性色', () => {
    expect(creditTypeView('weird')).toEqual({ label: 'weird', tone: 'neutral' });
  });

  it('null → 占位符 + 中性色', () => {
    expect(creditTypeView(null)).toEqual({ label: '—', tone: 'neutral' });
  });
});

describe('healthCheckView', () => {
  it('已知取值', () => {
    expect(healthCheckView('healthy')).toEqual({ label: '健康', tone: 'success' });
    expect(healthCheckView('unhealthy')).toEqual({ label: '异常', tone: 'error' });
  });

  it('未知取值显示原值 + 中性色', () => {
    expect(healthCheckView('weird')).toEqual({ label: 'weird', tone: 'neutral' });
  });

  it('null → 占位符 + 中性色', () => {
    expect(healthCheckView(null)).toEqual({ label: '—', tone: 'neutral' });
  });
});
