import { LoaderCircle, Send, TriangleAlert, X } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  AUTH_MODE_LABEL,
  DISPLAY_ONLY_LABEL,
  ENDPOINT_METHOD_TONE,
  PLAYGROUND_RATE_LIMIT_NOTE,
  SEND_SHORTCUT_LABEL_MAC,
  SEND_SHORTCUT_LABEL_OTHER,
} from '../constants';
import type { EndpointFormValues, PlaygroundEndpoint, PlaygroundResponse } from '../types';
import {
  buildCurl,
  buildNodeExample,
  buildPythonExample,
  canSendRequest,
  type EndpointFormValidation,
  isMacPlatform,
} from '../utils';
import { CodeSampleTabs } from './CodeSampleTabs';
import { EndpointParamForm } from './EndpointParamForm';
import { ResponseViewer } from './ResponseViewer';

export type EndpointPanelProps = {
  endpoint: PlaygroundEndpoint;
  formValues: EndpointFormValues;
  validation: EndpointFormValidation;
  apiBaseUrl: string;
  apiKey: string | null;
  /** 有请求正在进行 */
  isPending: boolean;
  /** 属于当前端点的响应；切换端点后回到空态 */
  response: PlaygroundResponse | null;
  onFormValuesChange: (next: EndpointFormValues) => void;
  onSend: () => void;
  onCancel: () => void;
  /** 标题容器：从快速工具跳到某个端点时把焦点落到这里 */
  titleRef: Ref<HTMLDivElement>;
  /** 「响应」标题：快速创建会话后页面滚动到响应查看器并把焦点落到这里 */
  responseTitleRef: Ref<HTMLHeadingElement>;
  /** 响应查看器上方的附加内容（创建会话成功后的「连接地址」行） */
  aboveResponse?: ReactNode;
};

const SECTION_CLASS = 'space-y-3 border-t border-border pt-4';
const SECTION_TITLE_CLASS = 'text-sm font-semibold text-foreground';

/** 右栏的端点面板：标题、说明、参数、代码示例、发送、响应 */
export function EndpointPanel({
  endpoint,
  formValues,
  validation,
  apiBaseUrl,
  apiKey,
  isPending,
  response,
  onFormValuesChange,
  onSend,
  onCancel,
  titleRef,
  responseTitleRef,
  aboveResponse,
}: EndpointPanelProps) {
  const canSend = canSendRequest(endpoint, validation, apiKey, isPending);
  // auth = apiKey 但当前没有 Key 时，按钮位置换成提示
  const missingApiKey = endpoint.auth === 'apiKey' && !apiKey;
  const shortcutLabel = isMacPlatform() ? SEND_SHORTCUT_LABEL_MAC : SEND_SHORTCUT_LABEL_OTHER;
  const sectionId = (key: string) => `playground-section-${endpoint.id}-${key}`;

  return (
    <Card data-testid="playground-endpoint-panel" className="min-w-0 gap-5 py-5">
      <CardHeader className="gap-2">
        <div
          ref={titleRef}
          tabIndex={-1}
          data-testid="playground-endpoint-title"
          className="flex flex-wrap items-center gap-2 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <StatusBadge tone={ENDPOINT_METHOD_TONE[endpoint.method]}>{endpoint.method}</StatusBadge>
          <code className="min-w-0 truncate font-mono text-sm text-foreground" title={endpoint.path}>
            {endpoint.path}
          </code>
          <h2 className="text-base font-semibold text-foreground">{endpoint.summary}</h2>
          <StatusBadge tone="neutral">
            {endpoint.displayOnly ? DISPLAY_ONLY_LABEL : AUTH_MODE_LABEL[endpoint.auth]}
          </StatusBadge>
        </div>
        <p className="text-sm text-muted-foreground">{endpoint.description}</p>
        {endpoint.note ? (
          <p className="flex items-start gap-1.5 text-sm text-warning-text">
            <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
            {endpoint.note}
          </p>
        ) : null}
      </CardHeader>

      <CardContent className="space-y-5">
        {/* 只作说明的卡片（登录）没有参数表单：请求体示例写在说明里 */}
        {!endpoint.displayOnly ? (
          <section className={SECTION_CLASS} aria-labelledby={sectionId('params')}>
            <h2 id={sectionId('params')} className={SECTION_TITLE_CLASS}>
              参数
            </h2>
            <EndpointParamForm
              endpoint={endpoint}
              values={formValues}
              validation={validation}
              onChange={onFormValuesChange}
              onSend={onSend}
            />
          </section>
        ) : null}

        <section className={SECTION_CLASS} aria-labelledby={sectionId('code')}>
          <h2 id={sectionId('code')} className={SECTION_TITLE_CLASS}>
            代码示例
          </h2>
          {/* 示例随表单的值即时更新 */}
          <CodeSampleTabs
            curl={buildCurl(endpoint, formValues, apiBaseUrl, apiKey)}
            node={buildNodeExample(endpoint, formValues, apiBaseUrl, apiKey)}
            python={buildPythonExample(endpoint, formValues, apiBaseUrl, apiKey)}
            apiKey={apiKey}
          />
        </section>

        {!endpoint.displayOnly ? (
          <div className="space-y-2 border-t border-border pt-4">
            <div className="flex flex-wrap items-center gap-2">
              {missingApiKey ? (
                <span className="text-sm text-muted-foreground">请先生成 API Key</span>
              ) : (
                <Button type="button" data-testid="playground-send" disabled={!canSend} onClick={onSend}>
                  {isPending ? <LoaderCircle aria-hidden className="animate-spin" /> : <Send aria-hidden />}
                  {isPending ? '发送中…' : '发送请求'}
                </Button>
              )}
              {isPending ? (
                <Button type="button" variant="outline" data-testid="playground-cancel" onClick={onCancel}>
                  <X aria-hidden />
                  取消
                </Button>
              ) : null}
              {endpoint.bodyMode === 'json' ? (
                <span className="text-xs text-muted-foreground">{shortcutLabel}</span>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">{PLAYGROUND_RATE_LIMIT_NOTE}</p>
          </div>
        ) : null}

        {/* 滚动到这里时留出内容区上内边距，和右侧停靠的实时画面面板上沿对齐 */}
        <section className={`${SECTION_CLASS} scroll-mt-6`} aria-labelledby={sectionId('response')}>
          <h2
            id={sectionId('response')}
            ref={responseTitleRef}
            tabIndex={-1}
            className={`${SECTION_TITLE_CLASS} w-fit rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50`}
          >
            响应
          </h2>
          {aboveResponse}
          <ResponseViewer response={response} spec={endpoint} isPending={isPending} />
        </section>
      </CardContent>
    </Card>
  );
}
