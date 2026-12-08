import { CircleAlert } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { EndpointFormValues, PlaygroundEndpoint } from '../types';
import type { EndpointFormValidation } from '../utils';

export type EndpointParamFormProps = {
  endpoint: PlaygroundEndpoint;
  values: EndpointFormValues;
  validation: EndpointFormValidation;
  onChange: (next: EndpointFormValues) => void;
  /** JSON 文本框里按 Ctrl+Enter（Mac 上 ⌘+Enter）发送 */
  onSend: () => void;
};

const ERROR_CLASS = 'flex items-center gap-1 text-xs text-destructive-text';

const JSON_BODY_ID = 'playground-json-body';
const FILE_INPUT_ID = 'playground-file-input';

/** 端点的参数表单：路径参数输入、JSON 请求体编辑、文件选择；校验在输入时即时做 */
export function EndpointParamForm({ endpoint, values, validation, onChange, onSend }: EndpointParamFormProps) {
  const handleShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSend();
    }
  };

  const hasPathParams = endpoint.params.length > 0;
  const hasBody = endpoint.bodyMode !== 'none';

  return (
    <div className="space-y-4">
      {endpoint.params.map((param) => {
        const error = validation.paramErrors[param.name];
        const inputId = `playground-path-${endpoint.id}-${param.name}`;
        return (
          <div key={param.name} className="space-y-1.5">
            <Label htmlFor={inputId}>{param.label}</Label>
            <Input
              id={inputId}
              value={values.pathParams[param.name] ?? ''}
              placeholder={param.placeholder}
              onChange={(event) =>
                onChange({ ...values, pathParams: { ...values.pathParams, [param.name]: event.target.value } })
              }
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${inputId}-error` : undefined}
              className="font-mono"
              data-testid="playground-path-param"
              data-param-name={param.name}
            />
            {error ? (
              <p id={`${inputId}-error`} role="alert" className={ERROR_CLASS}>
                <CircleAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
                {error}
              </p>
            ) : null}
          </div>
        );
      })}

      {endpoint.bodyMode === 'json' ? (
        <div className="space-y-1.5">
          <Label htmlFor={JSON_BODY_ID}>请求体（JSON）</Label>
          <Textarea
            id={JSON_BODY_ID}
            value={values.body}
            onChange={(event) => onChange({ ...values, body: event.target.value })}
            onKeyDown={handleShortcut}
            rows={8}
            spellCheck={false}
            aria-invalid={validation.bodyError ? true : undefined}
            aria-describedby={
              [validation.bodyError ? `${JSON_BODY_ID}-error` : '', endpoint.bodyHint ? `${JSON_BODY_ID}-hint` : '']
                .filter(Boolean)
                .join(' ') || undefined
            }
            className="min-h-36 resize-y font-mono text-[13px] leading-5"
            data-testid="playground-json-body"
          />
          {validation.bodyError ? (
            <p id={`${JSON_BODY_ID}-error`} role="alert" className={ERROR_CLASS}>
              <CircleAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
              {validation.bodyError}
            </p>
          ) : null}
          {endpoint.bodyHint ? (
            <p id={`${JSON_BODY_ID}-hint`} className="text-xs text-muted-foreground">
              {endpoint.bodyHint}
            </p>
          ) : null}
        </div>
      ) : null}

      {endpoint.bodyMode === 'file' ? (
        <div className="space-y-1.5">
          <Label htmlFor={FILE_INPUT_ID}>上传文件</Label>
          <Input
            id={FILE_INPUT_ID}
            type="file"
            onChange={(event) => onChange({ ...values, file: event.target.files?.[0] ?? null })}
            data-testid="playground-file-input"
          />
          {/* 原生控件自带的文字跟浏览器语言走，这里统一再显示一行 */}
          <p className="text-xs text-muted-foreground">{values.file ? values.file.name : '未选择文件'}</p>
        </div>
      ) : null}

      {!hasPathParams && !hasBody ? <p className="text-sm text-muted-foreground">这个接口不需要参数</p> : null}
    </div>
  );
}
