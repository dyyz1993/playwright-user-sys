import { db } from '../../config/database.js';
import { SessionStatus } from '@shared/types/index.js';
import type { Knex } from './types.js';

/** 会话终态：结算后再收到的心跳不能改动它的时间字段 */
const TERMINAL_SESSION_STATUSES: SessionStatus[] = [
  SessionStatus.DISCONNECTED,
  SessionStatus.ERROR,
  SessionStatus.EXPIRED,
  SessionStatus.COMPLETED,
];

/** 每批 whereIn 的 id 数上限（SQLite 对单条语句的绑定参数个数有限制，MySQL 默认也没必要一次塞太多） */
const ID_CHUNK_SIZE = 500;

export interface SessionLastActivityRow {
  id: string;
  status: string;
  /** 库里的最后活动时间；从没写过时为 null */
  last_activity: Date | null;
}

export const activityMethods = {
  /**
   * 按 id 批量取会话的状态和最后活动时间（心跳落库前用来判断哪些需要写）。
   * 只select 这三列，不解析 options 等大字段。
   */
  async findLastActivityByIds(ids: string[]): Promise<SessionLastActivityRow[]> {
    const uniqueIds = [...new Set(ids)];
    const rows: SessionLastActivityRow[] = [];
    for (let i = 0; i < uniqueIds.length; i += ID_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(i, i + ID_CHUNK_SIZE);
      const batch = await db('sessions').select('id', 'status', 'last_activity').whereIn('id', chunk);
      rows.push(...(batch as SessionLastActivityRow[]));
    }
    return rows;
  },

  /**
   * 批量写会话的最后活动时间，一个事务。每条 update 都带「非终态」条件：select 到写入之间会话可能刚好被结算，
   * 结算后的时间字段不能被心跳覆盖。返回实际写入的行数。
   */
  async touchLastActivity(entries: Array<{ id: string; last_activity: Date }>): Promise<number> {
    if (entries.length === 0) {
      return 0;
    }
    return db.transaction(async (trx: Knex.Transaction) => {
      let touched = 0;
      for (const entry of entries) {
        touched += await trx('sessions')
          .where({ id: entry.id })
          .whereNotIn('status', TERMINAL_SESSION_STATUSES)
          .update({ last_activity: entry.last_activity, updated_at: new Date() });
      }
      return touched;
    });
  },
};
