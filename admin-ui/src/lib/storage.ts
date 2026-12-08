const PREFIX = 'pus-admin.';

function fullKey(key: string): string {
  return `${PREFIX}${key}`;
}

export function loadSetting(key: string): string | null {
  try {
    return window.localStorage.getItem(fullKey(key));
  } catch {
    return null;
  }
}

export function saveSetting(key: string, value: string): void {
  try {
    window.localStorage.setItem(fullKey(key), value);
  } catch {
    // 隐私模式等场景写入会失败：偏好记不住不影响使用，静默忽略
  }
}
