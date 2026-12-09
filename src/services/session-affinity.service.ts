import { db } from '../config/database.js';
import { SessionStatus, type SessionCreateOptions } from '@shared/types/index.js';

/**
 * 会话亲和（feat/session-affinity）：登录态只存在于一台机器本地盘上的会话，
 * 建会话时优先回到那台机器，省掉一次重新登录。
 *
 * 判定（needsLoginStateAffinity）：只有两种会话需要亲和——
 * - sharedUserData: true：共享用户数据目录 <USER_DATA_DIR>/<userId>/shared 在机器本地盘，
 *   会话结束整棵保留（machine 端 browser-lifecycle 只清缓存清单）
 * - storageStatePath：指向机器本地文件的登录态
 * 内联 storageState / cookies / localStorage 每次建会话都随请求注入，换机器不丢，不需要亲和。
 *
 * 推断（findLoginStateHomeMachineId）：sessions 表里该用户最近一条匹配会话行的 machine_id。
 * 终态行也有效：目录 / 文件不随会话结束删除，最后一台跑过它的机器就是登录态所在地。
 *
 * 修订（2026-12-09）：该用户此刻有活跃共享会话（created / connected 且 sharedUserData:true，
 * 在哪台机器都算）时，共享会话请求不做亲和、返回 null——机器端限制每用户同时只能有
 * 1 个共享会话（SHARED_SESSION_EXISTS），亲和会把「再建一个共享会话」从看运气变成确定撞限制，
 * 那是行为回退。活跃会话结束后亲和自然恢复；storageStatePath 没有单例限制，不受这条影响。
 *
 * 这里只负责「推断」，选机器时的保护（在线 / 并发槽 / 熔断 / 过载）一概在
 * MachineModel.findAvailable 里照常生效：偏好机器不可用就回退按负载分配，亲和绝不绕过保护。
 * 「不可用」包含过载——生产环境跑 MACHINE_REJECT_WHEN_OVERLOADED=false，全部过载时
 * findAvailable 会把过载机器兜底塞回候选，但偏好只在「未过载的候选」里认领（见那里的注释），
 * 过载的偏好机器不会被选中，避免全部过载时还往最熟的那台压。
 */

/** 该会话的登录态是否只存在于某台机器的本地盘（需要亲和） */
export function needsLoginStateAffinity(options?: SessionCreateOptions): boolean {
  return options?.sharedUserData === true || typeof options?.storageStatePath === 'string';
}

/**
 * options 是 JSON 列：sqlite / 驱动返回字符串，MySQL 的 mysql2 驱动可能直接返回对象。
 * 解析失败（历史坏行）按「没有线索」处理，返回 null，绝不抛错。
 */
function parseStoredOptions(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;

  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/**
 * 该用户此刻是否有活跃共享会话（created / connected 且 sharedUserData:true）。
 * 活跃会话量级 = MAX_SESSIONS_PER_USER（默认 20），逐行 parse 成本可忽略。
 */
async function hasActiveSharedSession(userId: number): Promise<boolean> {
  const rows = await db('sessions')
    .where({ user_id: userId })
    .whereIn('status', [SessionStatus.CREATED, SessionStatus.CONNECTED])
    .whereNotNull('options')
    .select('options');

  for (const row of rows) {
    const options = parseStoredOptions(row.options);
    if (options && options.sharedUserData === true) {
      return true;
    }
  }
  return false;
}

/**
 * 该用户最近一条匹配会话行的 machine_id。
 *
 * 两层过滤：
 * 1. SQL 里按 options 的「字段名」LIKE 粗筛——混用用户（大部分会话不带登录态选项、偶尔带一次）
 *    的匹配行会被「created_at 倒序 limit 20」挤出窗口，亲和静默失效，粗筛解决这个。
 *    只用键名、不带冒号和值：CI 的 MySQL 里这一列是 JSON 类型，序列化会规范化格式
 *    （冒号后加空格），键名本身不受影响；sqlite 的 TEXT 列原样存 JSON，键名同样命中。
 * 2. JS 逐行精确判断（sharedUserData === true / 路径全等），LIKE 误命中（如 sharedUserData:false）
 *    在这里被排除。
 *
 * 行数上限 20 仍然保留（粗筛后的匹配行也应该有个界），走 idx_sessions_user_id。
 */
async function findLastMachineMatching(
  userId: number,
  optionsKey: 'sharedUserData' | 'storageStatePath',
  matches: (options: Record<string, unknown>) => boolean
): Promise<string | null> {
  const rows = await db('sessions')
    .where({ user_id: userId })
    .whereNotNull('machine_id')
    .where('options', 'like', `%${optionsKey}%`)
    .orderBy('created_at', 'desc')
    .limit(20)
    .select('machine_id', 'options');

  for (const row of rows) {
    const options = parseStoredOptions(row.options);
    if (options && matches(options)) {
      return String(row.machine_id);
    }
  }
  return null;
}

/**
 * 推断该用户登录态所在的目标机器 id；没有线索时返回 null。
 * - 共享会话请求：先看修订规则（有活跃共享会话 → null），再找最近的共享会话行
 * - storageStatePath 请求：找最近用「同一路径」的行（路径不同说明不是同一个文件，不算线索）
 */
export async function findLoginStateHomeMachineId(
  userId: number,
  options: SessionCreateOptions
): Promise<string | null> {
  if (options.sharedUserData === true) {
    if (await hasActiveSharedSession(userId)) {
      return null;
    }
    return findLastMachineMatching(userId, 'sharedUserData', (stored) => stored.sharedUserData === true);
  }

  if (typeof options.storageStatePath === 'string') {
    const storageStatePath = options.storageStatePath;
    return findLastMachineMatching(
      userId,
      'storageStatePath',
      (stored) => stored.storageStatePath === storageStatePath
    );
  }

  return null;
}
