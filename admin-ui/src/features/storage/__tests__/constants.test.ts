import { describe, expect, it } from 'vitest';
import {
  CLEANUP_DAYS_DEFAULT,
  CLEANUP_DAYS_MAX,
  CLEANUP_DAYS_MIN,
  STORAGE_CLEANUP_TYPES,
  STORAGE_CLEANUP_TYPE_DESCRIPTION,
  STORAGE_CLEANUP_TYPE_LABEL,
  STORAGE_DEFAULT_SORT,
  STORAGE_SORTABLE_COLUMNS,
} from '../constants';
import { storageListParamsSchema } from '../schemas';

describe('storage constants', () => {
  it('可排序列清单与 schema 的 sort 枚举完全一致', () => {
    const schemaOptions = storageListParamsSchema.shape.sort.removeCatch().options;
    expect([...STORAGE_SORTABLE_COLUMNS]).toEqual([...schemaOptions]);
  });

  it('默认排序为 totalSize 降序', () => {
    expect(STORAGE_DEFAULT_SORT).toEqual({ field: 'totalSize', order: 'desc' });
  });

  it('三种清理类型都有对应的中文标签和后果说明', () => {
    expect([...STORAGE_CLEANUP_TYPES]).toEqual(['sessions', 'shared', 'all']);
    for (const type of STORAGE_CLEANUP_TYPES) {
      expect(STORAGE_CLEANUP_TYPE_LABEL[type].length).toBeGreaterThan(0);
      expect(STORAGE_CLEANUP_TYPE_DESCRIPTION[type].length).toBeGreaterThan(0);
      expect(STORAGE_CLEANUP_TYPE_DESCRIPTION[type]).toContain('此操作不可撤销');
    }
  });

  it('过期天数的默认值、最小值、最大值正确', () => {
    expect(CLEANUP_DAYS_DEFAULT).toBe(30);
    expect(CLEANUP_DAYS_MIN).toBe(1);
    expect(CLEANUP_DAYS_MAX).toBe(3650);
  });
});
