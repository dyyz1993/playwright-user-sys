import { readdir, stat } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { STORAGE_CONFIG } from '../config/storage.config.js';
import { logger } from '../shared/utils/logger.js';

/**
 * Storage statistics for a user
 */
export interface UserStorageStats {
  /** Total size of all sessions in bytes */
  sessionsSize: number;
  /** Total size of shared data in bytes */
  sharedSize: number;
  /** Combined total size in bytes */
  totalSize: number;
}

/**
 * Storage limit check result
 */
export interface StorageLimitCheck {
  /** Whether user can create a new session */
  canCreateSession: boolean;
  /** Whether user can create shared data */
  canCreateShared: boolean;
  /** Reason if limit exceeded */
  reason?: string;
  /** Current storage statistics */
  stats?: UserStorageStats;
}

/**
 * 存储相关的纯逻辑（B-09 起：统计与清理都落在机器端，见 admin-storage-cluster.service 与
 * machine/services/storage-usage.service；管理端不再读自己盘上的 data/user-data）。
 *
 * 这里只保留两样：目录大小计算（管理端自己的 uploads / screenshots / temp 目录还在用）
 * 和配额判定的纯函数。checkUserStorageLimit 目前没有调用方——「超限」只在存储页标红提示，
 * 不拦创建会话（用户 2026-12-08 拍板维持现状），以后要接入创建流程再说。
 */
export class StorageService {
  /**
   * Format bytes to human-readable string
   * @param bytes - Number of bytes
   * @param decimals - Number of decimal places (default: 2)
   * @returns Formatted string (e.g., "1.5 GB")
   */
  static formatBytes(bytes: number, decimals: number = 2): string {
    if (bytes === 0) return '0 Bytes';

    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];

    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
  }

  /**
   * Calculate directory size recursively
   * @param dirPath - Absolute path to directory
   * @returns Total size in bytes
   */
  static async getDirectorySize(dirPath: string): Promise<number> {
    try {
      // Check if directory exists
      if (!existsSync(dirPath)) {
        return 0;
      }

      let totalSize = 0;
      const entries = await readdir(dirPath, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = join(dirPath, entry.name);

        if (entry.isDirectory()) {
          // Recursively calculate subdirectory size
          totalSize += await this.getDirectorySize(fullPath);
        } else if (entry.isFile()) {
          // Get file size
          try {
            const stats = await stat(fullPath);
            totalSize += stats.size;
          } catch (error: unknown) {
            // File might have been deleted, skip it
            logger.warn(`Failed to stat file ${fullPath}: ${error}`);
          }
        }
      }

      return totalSize;
    } catch (error: unknown) {
      // Directory doesn't exist or cannot be accessed
      logger.warn(`Failed to calculate directory size for ${dirPath}: ${error}`);
      return 0;
    }
  }

  /**
   * Check if user storage exceeds limits（纯函数：不再读本地磁盘，统计由调用方传入）
   * @param stats - Current storage statistics
   * @param additionalSessionSize - Optional additional session size to check
   * @returns Storage limit check result
   */
  static checkUserStorageLimit(stats: UserStorageStats, additionalSessionSize: number = 0): StorageLimitCheck {
    // Check total storage limit
    if (stats.totalSize + additionalSessionSize > STORAGE_CONFIG.MAX_TOTAL_SIZE_PER_USER) {
      return {
        canCreateSession: false,
        canCreateShared: false,
        reason:
          `Total storage limit exceeded. Current: ${this.formatBytes(stats.totalSize)}, ` +
          `Limit: ${this.formatBytes(STORAGE_CONFIG.MAX_TOTAL_SIZE_PER_USER)}`,
        stats,
      };
    }

    // Check shared storage limit
    if (stats.sharedSize > STORAGE_CONFIG.MAX_SHARED_SIZE_PER_USER) {
      return {
        canCreateSession: true,
        canCreateShared: false,
        reason:
          `Shared storage limit exceeded. Current: ${this.formatBytes(stats.sharedSize)}, ` +
          `Limit: ${this.formatBytes(STORAGE_CONFIG.MAX_SHARED_SIZE_PER_USER)}`,
        stats,
      };
    }

    // Check if adding a new session would exceed limits
    const projectedTotal = stats.totalSize + additionalSessionSize;

    const canCreateSession =
      projectedTotal <= STORAGE_CONFIG.MAX_TOTAL_SIZE_PER_USER &&
      additionalSessionSize <= STORAGE_CONFIG.MAX_SESSION_SIZE;

    // Can always create shared if within limits
    const canCreateShared = true;

    if (!canCreateSession && additionalSessionSize > 0) {
      return {
        canCreateSession: false,
        canCreateShared,
        reason:
          additionalSessionSize > STORAGE_CONFIG.MAX_SESSION_SIZE
            ? `Session size exceeds maximum limit of ${this.formatBytes(STORAGE_CONFIG.MAX_SESSION_SIZE)}`
            : `Insufficient storage space. Available: ${this.formatBytes(STORAGE_CONFIG.MAX_TOTAL_SIZE_PER_USER - stats.totalSize)}`,
        stats,
      };
    }

    return {
      canCreateSession,
      canCreateShared,
      stats,
    };
  }
}
