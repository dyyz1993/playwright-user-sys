import fsSync from 'fs';
import { z } from 'zod';
import { logger } from '@shared/utils/logger.js';
import { CloudflareRemoteBrowserProvider } from './providers/cloudflare.js';
import { StaticWsRemoteBrowserProvider } from './providers/static-ws.js';
import { KernelRemoteBrowserProvider } from './providers/kernel.js';
import { BrowserbaseRemoteBrowserProvider } from './providers/browserbase.js';
import { HyperbrowserRemoteBrowserProvider } from './providers/hyperbrowser.js';
import { BrowserlessRemoteBrowserProvider } from './providers/browserless.js';
import { selectRemoteProvider } from './selector.js';
import type { RemoteBrowserProvider } from './provider.js';

/**
 * 远程浏览器后端配置（PR-1 起步，PR-3 扩到六种 kind）。
 *
 * 环境变量 REMOTE_BROWSERS_CONFIG 指向一个 JSON 文件；**没设这个 env 或文件不存在 =
 * 功能完全关闭**，机器端行为与没有这个功能时逐字节一致。
 * 文件里只放环境变量的名字（凭据名），不放密钥值；运行时从进程环境取值，
 * 取不到的 provider 跳过并 warn 一次，密钥值绝不进日志。
 *
 * 文件示例（providers 数组，kind 决定必填项）：
 * ```json
 * {
 *   "providers": [
 *     { "name": "cf-free", "kind": "cloudflare", "accountIdEnv": "CF_ACCOUNT_ID",
 *       "apiTokenEnv": "CF_API_TOKEN", "maxConcurrent": 3, "keepAliveMs": 600000,
 *       "dailyBudgetMinutes": 9 },
 *     { "name": "kernel", "kind": "kernel", "apiKeyEnv": "KERNEL_API_KEY",
 *       "maxConcurrent": 5, "keepAliveMs": 60000 },
 *     { "name": "browserbase", "kind": "browserbase", "apiKeyEnv": "BROWSERBASE_API_KEY",
 *       "maxConcurrent": 3, "region": "ap-southeast-1", "maxSessionSeconds": 600 },
 *     // hyperbrowser 免费档每月 5,000 credits（月刷新）、1 个并发浏览器、无需绑卡；
 *     // 每多一个并发要升级档位，所以免费档 maxConcurrent 填 1
 *     { "name": "hyperbrowser", "kind": "hyperbrowser", "apiKeyEnv": "HYPERBROWSER_API_KEY",
 *       "maxConcurrent": 1, "maxSessionSeconds": 600 },
 *     // browserless 免费档每月 1,000 units（1 unit = 30 秒，约 8.3 小时）、2 个并发、
 *     // 单会话最长 120 秒（超过服务端在握手阶段拒绝）、无需绑卡；
 *     // maxSessionSeconds 不填默认 120，显式配更大的值（付费档）会被尊重
 *     { "name": "browserless", "kind": "browserless", "apiKeyEnv": "BROWSERLESS_API_KEY",
 *       "maxConcurrent": 2, "wsBaseUrlEnv": "BROWSERLESS_HOST" },
 *     { "name": "manual", "kind": "static-ws", "wsEndpointEnv": "TEST_WS", "maxConcurrent": 1 }
 *   ]
 * }
 * ```
 * 字段说明：
 * - `apiKeyEnv` 是 `apiTokenEnv` 的通用别名（kernel / browserbase / hyperbrowser /
 *   browserless 四种 kind 二选一，都填时 apiKeyEnv 优先）；
 * - `region`：browserbase 的会话区域（缺省 ap-southeast-1）、hyperbrowser 的会话区域
 *   （缺省不传，走厂商默认）；其它 kind 忽略；
 * - `maxSessionSeconds`：会话总时长上限（秒）；显式配置一律尊重（不按 kind 夹取），
 *   不填时默认值按 kind 定：browserless 默认 120（免费档单会话最长 120 秒，超过会被
 *   服务端在握手阶段拒绝）、其它 kind 默认 600；browserbase / hyperbrowser /
 *   browserless 换算成各家创建参数的会话时长；
 * - `wsBaseUrlEnv`：browserless 的主机地址所在的环境变量名（缺省走免费档默认区域主机）；
 * - `keepAliveMs`：cloudflare / kernel 的保活毫秒数（kernel 换算成 timeout_seconds）。
 *
 * 坏配置（JSON 解析失败、重复 name、非法 kind、maxConcurrent < 1、kind 缺必填字段）
 * 抛人话错误：机器端入口在启动时调用 getRemoteBrowserRuntime() 完成校验，配置坏了直接启动失败。
 */

const nonEmptyString = z.string().trim().min(1);

const remoteProviderItemSchema = z
  .object({
    name: nonEmptyString,
    kind: z.enum(['cloudflare', 'static-ws', 'kernel', 'browserbase', 'hyperbrowser', 'browserless']),
    /** cloudflare：账号 ID 存在哪个环境变量里 */
    accountIdEnv: nonEmptyString.optional(),
    /** cloudflare：API Token 存在哪个环境变量里 */
    apiTokenEnv: nonEmptyString.optional(),
    /** static-ws：固定 ws 地址存在哪个环境变量里 */
    wsEndpointEnv: nonEmptyString.optional(),
    /** kernel / browserbase / hyperbrowser / browserless：API Key 存在哪个环境变量里（apiTokenEnv 的通用别名） */
    apiKeyEnv: nonEmptyString.optional(),
    /** browserless：主机地址存在哪个环境变量里（缺省走免费档默认区域主机） */
    wsBaseUrlEnv: nonEmptyString.optional(),
    /** browserbase / hyperbrowser：会话区域 */
    region: nonEmptyString.optional(),
    /** 会话总时长上限（秒）；显式配置一律尊重，不填时默认值按 kind 定
     *  （browserless 免费档单会话最长 120 秒、超过握手被拒，默认 120；其它 kind 默认 600） */
    maxSessionSeconds: z.coerce.number().int().positive().optional(),
    maxConcurrent: z.coerce.number().int().min(1, 'maxConcurrent 必须 >= 1'),
    /** cloudflare / kernel：创建会话时带的保活毫秒数（kernel 换算成 timeout_seconds） */
    keepAliveMs: z.coerce.number().int().positive().optional(),
    /** 当日运行分钟预算（所有需要凭据的 kind 通用） */
    dailyBudgetMinutes: z.coerce.number().int().positive().optional(),
  })
  .superRefine((item, ctx) => {
    if (item.kind === 'cloudflare') {
      if (!item.accountIdEnv) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['accountIdEnv'],
          message: 'kind=cloudflare 需要 accountIdEnv',
        });
      }
      if (!item.apiTokenEnv) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['apiTokenEnv'],
          message: 'kind=cloudflare 需要 apiTokenEnv',
        });
      }
    }
    if (item.kind === 'static-ws' && !item.wsEndpointEnv) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['wsEndpointEnv'],
        message: 'kind=static-ws 需要 wsEndpointEnv',
      });
    }
    // 这四种 kind 靠一把 API Key 鉴权：apiKeyEnv / apiTokenEnv 二选一
    if (
      (item.kind === 'kernel' ||
        item.kind === 'browserbase' ||
        item.kind === 'hyperbrowser' ||
        item.kind === 'browserless') &&
      !item.apiKeyEnv &&
      !item.apiTokenEnv
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['apiKeyEnv'],
        message: `kind=${item.kind} 需要 apiKeyEnv（或等价的 apiTokenEnv）`,
      });
    }
  });

const remoteBrowsersConfigSchema = z.object({
  providers: z.array(remoteProviderItemSchema).min(1, 'providers 不能为空'),
});

export type RemoteBrowsersConfig = z.infer<typeof remoteBrowsersConfigSchema>;

export interface RemoteBrowserRuntime {
  /** 可用的 provider（凭据缺失的已被跳过） */
  providers: RemoteBrowserProvider[];
  /** 选一个能接会话的 provider；全部不行时抛 NoRemoteCapacityError */
  selectProvider(): RemoteBrowserProvider;
  findProvider(name: string): RemoteBrowserProvider | undefined;
  /** 一行摘要（provider 名、kind、并发上限），不含任何凭据 */
  summary(): string;
}

/** 解析配置 JSON 文本。解析失败 / 校验失败都抛带原因的 Error（人话） */
export function parseRemoteBrowsersConfigJson(raw: string): RemoteBrowsersConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error: unknown) {
    throw new Error(`远程浏览器配置解析失败（不是合法 JSON）: ${(error as Error).message}`);
  }
  const result = remoteBrowsersConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`远程浏览器配置无效: ${issues}`);
  }
  const names = new Set<string>();
  for (const provider of result.data.providers) {
    if (names.has(provider.name)) {
      throw new Error(`远程浏览器配置无效: provider name 重复: ${provider.name}`);
    }
    names.add(provider.name);
  }
  return result.data;
}

/** 读配置文件（注入 fs 便于测试）。文件不存在不算错误：功能完全关闭 */
function readConfigFile(path: string, readFile: (p: string) => string): string | null {
  try {
    return readFile(path);
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'EACCES' || code === 'EISDIR') {
      return null;
    }
    throw error;
  }
}

function buildProviders(config: RemoteBrowsersConfig, env: NodeJS.ProcessEnv): RemoteBrowserProvider[] {
  const providers: RemoteBrowserProvider[] = [];
  for (const item of config.providers) {
    if (item.kind === 'cloudflare') {
      const accountId = item.accountIdEnv ? env[item.accountIdEnv] : undefined;
      const apiToken = item.apiTokenEnv ? env[item.apiTokenEnv] : undefined;
      if (!accountId || !apiToken) {
        // 只打环境变量名，绝不打值
        logger.warn(
          `远程浏览器 provider "${item.name}" 跳过：环境变量未设置 (${item.accountIdEnv ?? '-'}, ${item.apiTokenEnv ?? '-'})`
        );
        continue;
      }
      providers.push(
        new CloudflareRemoteBrowserProvider({
          name: item.name,
          accountId,
          apiToken,
          maxConcurrent: item.maxConcurrent,
          keepAliveMs: item.keepAliveMs,
          dailyBudgetMinutes: item.dailyBudgetMinutes,
        })
      );
    } else if (item.kind === 'kernel' || item.kind === 'browserbase' || item.kind === 'hyperbrowser') {
      const apiKey = resolveApiKey(item, env);
      if (!apiKey) {
        // 只打环境变量名，绝不打值
        logger.warn(
          `远程浏览器 provider "${item.name}" 跳过：环境变量未设置 (${item.apiKeyEnv ?? '-'}, ${item.apiTokenEnv ?? '-'})`
        );
        continue;
      }
      const base = {
        name: item.name,
        apiKey,
        maxConcurrent: item.maxConcurrent,
        dailyBudgetMinutes: item.dailyBudgetMinutes,
        maxSessionSeconds: item.maxSessionSeconds,
      };
      if (item.kind === 'kernel') {
        providers.push(new KernelRemoteBrowserProvider({ ...base, keepAliveMs: item.keepAliveMs }));
      } else if (item.kind === 'browserbase') {
        providers.push(new BrowserbaseRemoteBrowserProvider({ ...base, region: item.region }));
      } else {
        providers.push(new HyperbrowserRemoteBrowserProvider({ ...base, region: item.region }));
      }
    } else if (item.kind === 'browserless') {
      const apiKey = resolveApiKey(item, env);
      if (!apiKey) {
        logger.warn(
          `远程浏览器 provider "${item.name}" 跳过：环境变量未设置 (${item.apiKeyEnv ?? '-'}, ${item.apiTokenEnv ?? '-'})`
        );
        continue;
      }
      // 显式配了 wsBaseUrlEnv 就必须能取到值：取不到说明环境少配了，
      // 悄悄回落到默认区域会把流量发到错的区域，所以跳过这个 provider
      let host: string | undefined;
      if (item.wsBaseUrlEnv) {
        host = env[item.wsBaseUrlEnv];
        if (!host) {
          logger.warn(`远程浏览器 provider "${item.name}" 跳过：环境变量未设置 (${item.wsBaseUrlEnv})`);
          continue;
        }
      }
      providers.push(
        new BrowserlessRemoteBrowserProvider({
          name: item.name,
          apiKey,
          maxConcurrent: item.maxConcurrent,
          dailyBudgetMinutes: item.dailyBudgetMinutes,
          maxSessionSeconds: item.maxSessionSeconds,
          host,
        })
      );
    } else {
      const wsEndpoint = item.wsEndpointEnv ? env[item.wsEndpointEnv] : undefined;
      if (!wsEndpoint) {
        logger.warn(`远程浏览器 provider "${item.name}" 跳过：环境变量未设置 (${item.wsEndpointEnv ?? '-'})`);
        continue;
      }
      providers.push(
        new StaticWsRemoteBrowserProvider({
          name: item.name,
          wsEndpoint,
          maxConcurrent: item.maxConcurrent,
        })
      );
    }
  }
  return providers;
}

/** 四种 API Key kind 的取值：apiKeyEnv / apiTokenEnv 等价，都填时 apiKeyEnv 优先 */
function resolveApiKey(item: { apiKeyEnv?: string; apiTokenEnv?: string }, env: NodeJS.ProcessEnv): string | undefined {
  return (item.apiKeyEnv ? env[item.apiKeyEnv] : undefined) ?? (item.apiTokenEnv ? env[item.apiTokenEnv] : undefined);
}

function buildRuntime(env: NodeJS.ProcessEnv, readFile: (p: string) => string): RemoteBrowserRuntime | null {
  const path = env.REMOTE_BROWSERS_CONFIG?.trim();
  if (!path) {
    return null;
  }
  const raw = readConfigFile(path, readFile);
  if (raw === null) {
    // 文件不存在 = 功能完全关闭（与未配置等价），info 一条即可
    logger.info(`REMOTE_BROWSERS_CONFIG 指向的文件不存在，远程浏览器后端保持关闭: ${path}`);
    return null;
  }
  const config = parseRemoteBrowsersConfigJson(raw);
  const providers = buildProviders(config, env);
  if (providers.length === 0) {
    logger.warn('远程浏览器配置里没有可用的 provider（凭据环境变量都未设置），远程浏览器后端保持关闭');
    return null;
  }
  const runtime: RemoteBrowserRuntime = {
    providers,
    selectProvider: () => selectRemoteProvider(providers),
    findProvider: (name: string) => providers.find((provider) => provider.name === name),
    summary: () =>
      providers.map((provider) => `${provider.name}(${provider.kind}, 并发上限 ${provider.maxConcurrent})`).join(', '),
  };
  logger.info(`远程浏览器后端已启用: ${runtime.summary()}`);
  return runtime;
}

let cachedRuntime: RemoteBrowserRuntime | null | undefined;

/**
 * 取远程浏览器运行时（进程内单例，首次调用时加载并缓存）。
 * 返回 null = 功能关闭；配置坏了抛错（启动入口调用它完成启动期校验）。
 */
export function getRemoteBrowserRuntime(): RemoteBrowserRuntime | null {
  if (cachedRuntime === undefined) {
    cachedRuntime = buildRuntime(process.env, (p) => fsSync.readFileSync(p, 'utf-8'));
  }
  return cachedRuntime;
}

/** 测试用：清掉单例缓存，下次 getRemoteBrowserRuntime() 重新按当前环境加载 */
export function resetRemoteBrowserRuntimeForTests(): void {
  cachedRuntime = undefined;
}
