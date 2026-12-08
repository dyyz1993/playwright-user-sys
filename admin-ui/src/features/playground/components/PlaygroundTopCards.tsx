import type { ComponentProps } from 'react';
import type { useRuntimeConfig } from '@/api/queries';
import { cn } from '@/lib/utils';
import type { useMyApiKey, useResetMyApiKeyMutation } from '../api';
import { buildWsConnectUrl } from '../utils';
import { EnvInfoCard } from './EnvInfoCard';
import { MyApiKeyCard } from './MyApiKeyCard';
import { QuickToolButtons } from './QuickToolButtons';

type QuickToolsProps = Omit<ComponentProps<typeof QuickToolButtons>, 'hasApiKey' | 'managerUserName'>;

export type PlaygroundTopCardsProps = QuickToolsProps & {
  config: ReturnType<typeof useRuntimeConfig>;
  myKey: ReturnType<typeof useMyApiKey>;
  resetKey: ReturnType<typeof useResetMyApiKeyMutation>;
  /** 管理员自己的 Key；还没取到或是 null 时没有 Key */
  apiKey: string | null;
  /** API Base URL（环境信息加载失败时四行显示「—」，所以由页面按加载结果给） */
  apiBaseUrl: string | null;
  managerUserName: string | null;
  /** 实时画面面板打开着（桌面停靠在右侧）：上排两卡改成上下堆叠 */
  stacked: boolean;
};

/**
 * 上排两卡：环境信息、我的 API Key、快速工具。<1024px 上下堆叠；
 * 实时画面面板打开着时也上下堆叠（右栏只剩约一半宽度，两卡并排会把地址挤到换行）。
 */
export function PlaygroundTopCards({
  config,
  myKey,
  resetKey,
  apiKey,
  apiBaseUrl,
  managerUserName,
  stacked,
  ...quickTools
}: PlaygroundTopCardsProps) {
  return (
    <div className={cn('grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]', stacked && 'xl:grid-cols-1')}>
      <EnvInfoCard
        apiBaseUrl={apiBaseUrl}
        wsUrl={apiBaseUrl === null ? null : buildWsConnectUrl(apiBaseUrl)}
        grpcPort={apiBaseUrl === null ? null : (config.data?.grpcPort ?? null)}
        proxyPort={apiBaseUrl === null ? null : (config.data?.proxyPort ?? null)}
        loading={config.isPending}
        error={config.isError}
        managerUrlMissing={config.data?.managerUrl === null}
        apiKey={apiKey}
        onRetry={() => void config.refetch()}
      />
      <div className="grid min-w-0 content-start gap-4">
        <MyApiKeyCard
          apiKey={apiKey}
          loading={myKey.isPending}
          error={myKey.isError}
          onRetry={() => void myKey.refetch()}
          onRegenerate={() => resetKey.mutateAsync()}
          regenerating={resetKey.isPending}
        />
        <QuickToolButtons hasApiKey={apiKey !== null} managerUserName={managerUserName} {...quickTools} />
      </div>
    </div>
  );
}
