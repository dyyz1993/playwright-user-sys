import type { Ref } from 'react';
import { cn } from '@/lib/utils';
import { PLAYGROUND_ENDPOINTS } from '../api';
import type { EndpointFormValues, PlaygroundEndpoint, PlaygroundResponse } from '../types';
import type { EndpointFormValidation } from '../utils';
import { ConnectionAddressRow } from './ConnectionAddressRow';
import { EndpointBrowser } from './EndpointBrowser';
import { EndpointPanel } from './EndpointPanel';

export type PlaygroundEndpointAreaProps = {
  endpoint: PlaygroundEndpoint;
  formValues: EndpointFormValues;
  validation: EndpointFormValidation;
  apiBaseUrl: string;
  apiKey: string | null;
  /** 有请求正在进行 */
  isPending: boolean;
  /** 属于当前端点的响应；切换端点后是空态 */
  response: PlaygroundResponse | null;
  /** 实时画面面板打开着（桌面停靠在右侧）：端点目录收窄 */
  compact: boolean;
  onFormValuesChange: (next: EndpointFormValues) => void;
  onSend: () => void;
  onCancel: () => void;
  onSelectEndpoint: (id: string) => void;
  /** 响应查看器上方的「连接地址」行；没有可显示的地址时是 null */
  connectionAddress: { address: string; canViewLive: boolean; onViewLive: () => void } | null;
  /** 端点面板顶部的标题容器 */
  titleRef: Ref<HTMLDivElement>;
  /** 「响应」标题：页面滚动到响应查看器并把焦点落到这里 */
  responseTitleRef: Ref<HTMLHeadingElement>;
};

/**
 * 页面下排：左边端点目录、右边端点面板（参数 → 代码示例 → 发送 → 响应）。
 * <1024px 上下排列；实时画面面板打开着时目录收窄、端点名称隐藏。
 */
export function PlaygroundEndpointArea({
  endpoint,
  formValues,
  validation,
  apiBaseUrl,
  apiKey,
  isPending,
  response,
  compact,
  onFormValuesChange,
  onSend,
  onCancel,
  onSelectEndpoint,
  connectionAddress,
  titleRef,
  responseTitleRef,
}: PlaygroundEndpointAreaProps) {
  return (
    <div
      className={cn('grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]', compact && 'xl:grid-cols-[240px_minmax(0,1fr)]')}
    >
      <EndpointBrowser
        endpoints={PLAYGROUND_ENDPOINTS}
        selectedId={endpoint.id}
        onSelect={onSelectEndpoint}
        compact={compact}
      />
      <EndpointPanel
        endpoint={endpoint}
        formValues={formValues}
        validation={validation}
        apiBaseUrl={apiBaseUrl}
        apiKey={apiKey}
        isPending={isPending}
        response={response}
        onFormValuesChange={onFormValuesChange}
        onSend={onSend}
        onCancel={onCancel}
        titleRef={titleRef}
        responseTitleRef={responseTitleRef}
        aboveResponse={connectionAddress ? <ConnectionAddressRow {...connectionAddress} /> : null}
      />
    </div>
  );
}
