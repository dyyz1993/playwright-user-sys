/**
 * 把库里取出的时间统一成毫秒时间戳再比较。
 * 同一个 datetime 列取出来的形态并不固定：SQLite 下 knex 把 Date 存成毫秒数，经 CURRENT_TIMESTAMP
 * 默认值或手工 SQL 写入的是 'YYYY-MM-DD HH:mm:ss' 文本；MySQL 开了 dateStrings 取出来也是这种文本。
 * 类型对不上时直接比较会整个反掉（文本永远大于数字），所以在这里归一。
 * 不带时区的文本按 textZone 解析（默认 UTC）：SQLite 的 CURRENT_TIMESTAMP 恒为 UTC，MySQL 是连接时区
 * （调用方传 getDbTimestampZone()）。不要退回「按进程本地时区」读，主机不在 UTC 时会差出好几个小时。
 *
 * 放在独立的 utils 里（不依赖数据库 / 模型），会话超时、webhook 投递这些服务共用；
 * 不要把它挪回某个 service，否则别的模块为了一个时间函数会把整条依赖链带进来。
 */
export function toEpochMs(value: unknown, textZone: string = 'Z'): number | null {
  if (typeof value === 'number') {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    if (/^\d+$/.test(value)) {
      return Number(value);
    }
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)
      ? `${value.replace(' ', 'T')}${textZone}`
      : value;
    const parsed = Date.parse(normalized);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}
