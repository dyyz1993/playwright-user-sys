import { machineEnv } from '../machine/config.js';

/**
 * Storage configuration constants
 *
 * 会话 / 共享数据本身在机器端的用户数据目录里（管理端不落盘，见 B-09）；
 * 被 SHARED_CLEANUP_AGE_DAYS / ORPHAN_USERDATA_MAX_AGE_HOURS 取代的两个常量
 * 改为读机器端的环境变量（machineEnv，不设时有默认值）。
 *
 * 这两个值用 getter 惰性读取：machine/config → shared/utils/logger → 本文件存在模块加载环，
 * 顶层直接读 machineEnv 会在环上拿到还没初始化完的值（实测 undefined），getter 把读取推迟到调用时。
 */
export const STORAGE_CONFIG = {
  /** Maximum size per session (500MB) */
  MAX_SESSION_SIZE: 500 * 1024 * 1024,
  /** Maximum shared storage size per user (2GB) */
  MAX_SHARED_SIZE_PER_USER: 2 * 1024 * 1024 * 1024,
  /** Maximum total storage size per user (5GB) */
  MAX_TOTAL_SIZE_PER_USER: 5 * 1024 * 1024 * 1024,
  /** Cleanup shared data older than this many days（环境变量 SHARED_CLEANUP_AGE_DAYS，不设 30） */
  get SHARED_CLEANUP_AGE_DAYS() {
    return machineEnv.SHARED_CLEANUP_AGE_DAYS;
  },
  /** Screenshots older than this many days are auto-deleted */
  SCREENSHOT_MAX_AGE_DAYS: 7,
  /** Orphan user-data directories (from crashed sessions) older than this many hours are auto-deleted（环境变量 ORPHAN_USERDATA_MAX_AGE_HOURS，不设 6） */
  get ORPHAN_USERDATA_MAX_AGE_HOURS() {
    return machineEnv.ORPHAN_USERDATA_MAX_AGE_HOURS;
  },
  /** Log files older than this many days are auto-deleted on daily rotation */
  LOG_RETENTION_DAYS: 30,
};
