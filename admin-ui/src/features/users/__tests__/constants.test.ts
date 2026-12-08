import { describe, expect, it } from 'vitest';
import {
  BATCH_CREATE_DEFAULT_COUNT,
  BATCH_CREATE_MAX,
  BATCH_CREATE_MIN,
  BATCH_MAX,
  BATCH_PREFIX_MAX,
  BATCH_PREFIX_MIN,
  DRAWER_LOG_PAGE_SIZE,
  DRAWER_SESSION_PAGE_SIZE,
  RECHARGE_MAX,
  RECHARGE_MIN,
  RECHARGE_PRESETS,
  ROLE_OPTIONS,
  STATUS_OPTIONS,
  USER_PAGE_SIZE_OPTIONS,
  USER_SORT_COLUMNS,
} from '../constants';

describe('users constants', () => {
  it('分页、排序、充值与批量限制常量与设计文档一致', () => {
    expect(USER_PAGE_SIZE_OPTIONS).toEqual([10, 20, 50, 100]);
    expect(USER_SORT_COLUMNS).toEqual(['username', 'email', 'credits', 'created_at']);
    expect(RECHARGE_MIN).toBe(1);
    expect(RECHARGE_MAX).toBe(1_000_000);
    expect(RECHARGE_PRESETS).toEqual([100, 500, 1000]);
    expect(BATCH_MAX).toBe(100);
    expect(DRAWER_SESSION_PAGE_SIZE).toBe(5);
    expect(DRAWER_LOG_PAGE_SIZE).toBe(10);
    expect(BATCH_CREATE_MIN).toBe(1);
    expect(BATCH_CREATE_MAX).toBe(20);
    expect(BATCH_CREATE_DEFAULT_COUNT).toBe(5);
    expect(BATCH_PREFIX_MIN).toBe(3);
    expect(BATCH_PREFIX_MAX).toBe(30);
  });

  it('角色与状态筛选选项首项 value 为 undefined 表示全部', () => {
    expect(ROLE_OPTIONS).toEqual([
      { value: undefined, label: '全部角色' },
      { value: 'admin', label: '管理员' },
      { value: 'user', label: '普通用户' },
    ]);
    expect(STATUS_OPTIONS).toEqual([
      { value: undefined, label: '全部状态' },
      { value: 'active', label: '正常' },
      { value: 'inactive', label: '已停用' },
    ]);
  });
});
