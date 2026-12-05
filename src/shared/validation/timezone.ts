/**
 * 时区名是否有效（IANA 标识，如 Asia/Shanghai、UTC）
 * 用 Intl 自己校验，和浏览器的 Emulation.setTimezoneOverride 接受的取值一致
 */
export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}
