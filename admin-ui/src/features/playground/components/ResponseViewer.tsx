import { Clock, LoaderCircle, Send } from 'lucide-react';
import { CodeBlock } from '@/components/shared/CodeBlock';
import { EmptyState } from '@/components/shared/EmptyState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { formatBytes } from '@/lib/format';
import type { PlaygroundRequestSpec, PlaygroundResponse } from '../types';
import { IconCopyButton } from './IconCopyButton';
import {
  formatResponseBody,
  formatResponseBodyText,
  getResponseErrorSummary,
  getResponseHint,
  responseStatusTone,
} from '../utils';

export type ResponseViewerProps = {
  /** null = 这个端点还没有发过请求 */
  response: PlaygroundResponse | null;
  /** 发出这个响应的端点：401 的提示按鉴权方式区分 */
  spec: PlaygroundRequestSpec | null;
  isPending: boolean;
};

const NETWORK_FAILURE_TEXT = '网络连接失败';

/** 响应查看器：空态 / 发送中 / 已取消 / 状态行 + 错误摘要 + 提示 + 响应体 */
export function ResponseViewer({ response, spec, isPending }: ResponseViewerProps) {
  if (isPending) {
    return (
      <div
        data-testid="playground-response"
        className="flex items-center gap-2 rounded-lg border border-dashed bg-card px-4 py-6 text-sm text-muted-foreground"
      >
        <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
        发送中…
      </div>
    );
  }

  if (!response) {
    return (
      <div data-testid="playground-response">
        <EmptyState icon={Send} title="还没有发送请求" description="填好参数后点「发送请求」" />
      </div>
    );
  }

  if (response.cancelled) {
    return (
      <div
        data-testid="playground-response"
        className="rounded-lg border border-dashed bg-card px-4 py-6 text-sm text-muted-foreground"
      >
        请求已取消
      </div>
    );
  }

  const isNetworkFailure = response.status === 0;
  const statusText = isNetworkFailure ? NETWORK_FAILURE_TEXT : `${response.status} ${response.statusText}`.trim();
  const errorSummary = getResponseErrorSummary(response);
  const hint = spec ? getResponseHint(response, spec) : null;
  // 永远当文本渲染
  const code = formatResponseBody(response);
  const language = response.body !== undefined ? 'json' : 'text';

  return (
    <div data-testid="playground-response" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <StatusBadge tone={responseStatusTone(response.status)} testId="playground-response-status">
          {statusText}
        </StatusBadge>
        <span className="inline-flex items-center gap-1 tabular-nums">
          <Clock aria-hidden className="h-3.5 w-3.5" />
          {response.durationMs} ms
        </span>
        <span className="tabular-nums">{formatBytes(response.sizeBytes)}</span>
        {code ? (
          // 复制格式化后的完整响应文本（没有截断）；按钮是纯图标，可读名称「复制响应」
          <IconCopyButton
            className="ml-auto"
            value={formatResponseBodyText(response)}
            label="复制响应"
            testId="playground-response-copy"
          />
        ) : null}
      </div>

      {isNetworkFailure ? <p className="text-sm text-destructive-text">{response.errorText}</p> : null}
      {errorSummary ? <p className="text-sm text-destructive-text">{errorSummary}</p> : null}
      {hint ? <p className="text-sm text-warning-text">{hint}</p> : null}

      {code ? <CodeBlock code={code} language={language} testId="playground-response-body" /> : null}
    </div>
  );
}
