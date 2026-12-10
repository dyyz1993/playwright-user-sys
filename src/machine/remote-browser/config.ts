import fsSync from 'fs';
import { z } from 'zod';
import { logger } from '@shared/utils/logger.js';
import { CloudflareRemoteBrowserProvider } from './providers/cloudflare.js';
import { StaticWsRemoteBrowserProvider } from './providers/static-ws.js';
import { selectRemoteProvider } from './selector.js';
import type { RemoteBrowserProvider } from './provider.js';

/**
 * 远程浏览器后端配置（PR-1）。
 *
 * 环境变量 REMOTE_BROWSERS_CONFIG 指向一个 JSON 文件；**没设这个 env 或文件不存在 =
 * 功能完全关闭**，机器端行为与没有这个功能时逐字节一致。
 * 文件里只放环境变量的名字（凭据名），不放密钥值；运行时从进程环境取值，
 * 取不到的 provider 跳过并 warn 一次，密钥值绝不进日志。
 *
 * 坏配置（JSON 解析失败、重复 name、非法 kind、maxConcurrent < 1、kind 缺必填字段）
 * 抛人话错误：机器端入口在启动时调用 getRemoteBrowserRuntime() 完成校验，配置坏了直接启动失败。
 */

const nonEmptyString = z.string().trim().min(1);

const remoteProviderItemSchema = z
  .object({
    name: nonEmptyString,
    kind: z.enum(['cloudflare', 'static-ws']),
    /** cloudflare：账号 ID 存在哪个环境变量里 */
    accountIdEnv: nonEmptyString.optional(),
    /** cloudflare：API Token 存在哪个环境变量里 */
    apiTokenEnv: nonEmptyString.optional(),
    /** static-ws：固定 ws 地址存在哪个环境变量里 */
    wsEndpointEnv: nonEmptyString.optional(),
    maxConcurrent: z.coerce.number().int().min(1, 'maxConcurrent 必须 >= 1'),
    /** cloudflare：创建会话时带的 keep_alive（毫秒） */
    keepAliveMs: z.coerce.number().int().positive().optional(),
    /** cloudflare：当日运行分钟预算 */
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
