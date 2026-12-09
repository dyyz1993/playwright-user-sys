/**
 * 建会话日志的选项摘要：低敏字段打值，敏感字段只打「有没有 + 条数」，绝不还原内容。
 *
 * 背景：历史上 `createBrowserSession` 把 `JSON.stringify(options)` 整份打进 info 日志，
 * 内联 storageState 的 cookies（名字 + 值）、cookies / localStorage 记录、proxy 地址
 * （URL 里可能带账号密码）都落进了日志。这里把它们收敛成摘要，日志还能对上排障线索
 * （用了哪些字段、storageState 有几条 cookie），但拿不到任何凭证。
 *
 * 白名单之外的一切字段（历史调用方、将来新增的字段）都只打存在性，缺省安全：
 * 新增敏感字段忘了登记时，行为是「不打值」而不是「泄露」。
 */

/** 可以原样打值的低敏字段：布尔开关 / 尺寸 / IANA 时区名 / 数字用户 id / 会话 uuid（日志里到处都有，是排障关联键） */
const VALUE_KEYS = new Set(['sharedUserData', 'viewport', 'timezone', 'width', 'height', 'userId', 'sessionId']);

/** 记录型字段：打条数（键名可能是 cookie / localStorage 的名字，也不能打） */
const COUNT_KEYS = new Set(['cookies', 'localStorage', 'browserArgs', 'args']);

function summarizeValue(key: string, value: unknown): string {
  if (key === 'viewport' && typeof value === 'object' && value !== null) {
    const viewport = value as { width?: unknown; height?: unknown };
    if (typeof viewport.width === 'number' && typeof viewport.height === 'number') {
      return `${key}=${viewport.width}x${viewport.height}`;
    }
    return `${key}=有`;
  }
  return `${key}=${String(value)}`;
}

function summarizeCount(key: string, value: unknown): string {
  let count: number;
  if (Array.isArray(value)) {
    count = value.length;
  } else if (typeof value === 'object' && value !== null) {
    count = Object.keys(value as Record<string, unknown>).length;
  } else {
    // 形态不对（历史行 / 坏输入）：只说有，不猜内容
    return `${key}=有`;
  }
  return `${key}=有(${count} 个)`;
}

function summarizeStorageState(value: unknown): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'storageState=有';
  }
  const state = value as { cookies?: unknown; origins?: unknown };
  const cookieCount = Array.isArray(state.cookies) ? state.cookies.length : 0;
  const originCount = Array.isArray(state.origins) ? state.origins.length : 0;
  return `storageState=有(cookies:${cookieCount},origins:${originCount})`;
}

/**
 * 把会话选项整理成可安全进日志的一行摘要。
 * 入参用 object：管理端建会话的 options、WS 直连的查询参数、机器端转换后的启动选项都是它服务的形态。
 * 任何一步出错都返回占位文案：摘要生成失败绝不能把原始选项带出去。
 */
export function summarizeSessionOptions(options: object | null | undefined): string {
  if (!options || typeof options !== 'object') {
    return '{}';
  }

  try {
    const parts: string[] = [];
    // 排序键保证同一组选项的摘要在日志里逐字节稳定，方便 diff / 聚合
    const record = options as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    for (const key of keys) {
      const value = record[key];
      if (value === undefined) {
        continue;
      }
      if (key === 'storageState') {
        parts.push(summarizeStorageState(value));
      } else if (VALUE_KEYS.has(key)) {
        parts.push(summarizeValue(key, value));
      } else if (COUNT_KEYS.has(key)) {
        parts.push(summarizeCount(key, value));
      } else {
        // proxy / proxyBypass / userAgent / storageStatePath / 未知字段：只打存在性
        parts.push(`${key}=有`);
      }
    }
    return `{${parts.join(', ')}}`;
  } catch (error: unknown) {
    // 摘要生成失败：占位，不打印原始选项（catch 带 : unknown 是仓库守卫要求）
    return '(选项摘要生成失败，原始内容不打印)';
  }
}
