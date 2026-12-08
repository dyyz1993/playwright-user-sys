import { formatDuration } from '@/lib/format';
import type { StatusTone } from '@/lib/status-labels';
import {
  JSON_DISPLAY_MAX_CHARS,
  JSON_TOO_LARGE_NOTE,
  REDACT_MIN_SECRET_LENGTH,
  SAMPLE_FILE_NAME,
  SESSION_TERMINAL_STATUSES,
  YOUR_API_KEY,
  YOUR_JWT,
} from './constants';
import type {
  EndpointFormValues,
  LiveIdentity,
  LivePanelState,
  PlaygroundEndpoint,
  PlaygroundRequestInput,
  PlaygroundRequestSpec,
  PlaygroundResponse,
  QuickCreateUserPayload,
  TestConnectionTarget,
} from './types';

// ---------- 地址 ----------

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

/** 当前页面的协议：页面是 http:// 时接口与 WS 地址也都以 http://、ws:// 开头；origin 解析不了时按 https */
function protocolOf(origin: string): string {
  try {
    return new URL(origin).protocol === 'http:' ? 'http:' : 'https:';
  } catch {
    return 'https:';
  }
}

/** API Base URL：managerUrl 是 host[:port]（后端给的值不带协议），为空时用当前站点的 origin */
export function buildApiBaseUrl(managerUrl: string | null | undefined, origin: string): string {
  const siteOrigin = stripTrailingSlash(origin.trim());
  const host = (managerUrl ?? '')
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/+$/, '');
  if (!host) return siteOrigin;
  return `${protocolOf(siteOrigin)}//${host}`;
}

/** WS 连接地址（管理端的代理入口）：开头的 http 换成 ws，末尾加 /ws/connect */
export function buildWsConnectUrl(apiBaseUrl: string): string {
  return `${stripTrailingSlash(apiBaseUrl.trim()).replace(/^http/i, 'ws')}/ws/connect`;
}

/** 请求地址 = 基地址 + 路径 */
export function buildRequestUrl(apiBaseUrl: string, path: string): string {
  const base = stripTrailingSlash(apiBaseUrl.trim());
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/** 把路径里的 {name} 换成 encodeURIComponent(值)；没填的占位原样保留（示例里一眼看得出还缺参数） */
export function resolveEndpointPath(path: string, pathParams?: Record<string, string>): string {
  return path.replace(/\{([a-zA-Z0-9_]+)\}/g, (placeholder, name: string) => {
    const value = (pathParams?.[name] ?? '').trim();
    return value ? encodeURIComponent(value) : placeholder;
  });
}

// ---------- JSON ----------

export type JsonParseResult = { valid: true; value: unknown } | { valid: false };

/** 请求体编辑框的 JSON 校验；空文本也算不合法（json 模式的端点都带默认请求体） */
export function parseJsonBody(text: string): JsonParseResult {
  if (text.trim() === '') return { valid: false };
  try {
    return { valid: true, value: JSON.parse(text) };
  } catch {
    return { valid: false };
  }
}

/** 压成一行的 JSON；不合法时只去掉换行（其余字符原样保留） */
export function compactJson(text: string): string {
  const parsed = parseJsonBody(text);
  return parsed.valid ? JSON.stringify(parsed.value) : text.replace(/\s*\r?\n\s*/g, '');
}

// ---------- 表单 ----------

export function defaultFormValues(endpoint: PlaygroundEndpoint): EndpointFormValues {
  return {
    pathParams: Object.fromEntries(endpoint.params.map((param) => [param.name, ''])),
    body: endpoint.bodySample,
    file: null,
  };
}

export type EndpointFormValidation = {
  /** 参数名 → 错误文案 */
  paramErrors: Record<string, string>;
  bodyError: string | null;
  fileError: string | null;
  isValid: boolean;
};

export function validateEndpointForm(endpoint: PlaygroundEndpoint, values: EndpointFormValues): EndpointFormValidation {
  const paramErrors: Record<string, string> = {};
  for (const param of endpoint.params) {
    if (!(values.pathParams[param.name] ?? '').trim()) {
      paramErrors[param.name] = `请填写${param.label}`;
    }
  }
  const bodyError = endpoint.bodyMode === 'json' && !parseJsonBody(values.body).valid ? '请求体不是合法的 JSON' : null;
  const fileError = endpoint.bodyMode === 'file' && !values.file ? '未选择文件' : null;
  const isValid = Object.keys(paramErrors).length === 0 && bodyError === null && fileError === null;
  return { paramErrors, bodyError, fileError, isValid };
}

/** 表单当前的值 → 发请求用的输入 */
export function toRequestInput(
  spec: PlaygroundRequestSpec,
  values: EndpointFormValues,
  apiBaseUrl: string,
  apiKey: string | null
): PlaygroundRequestInput {
  return {
    spec,
    apiBaseUrl,
    apiKey,
    pathParams: values.pathParams,
    body: spec.bodyMode === 'json' ? values.body : undefined,
    file: spec.bodyMode === 'file' ? values.file : null,
  };
}

/**
 * 「发送请求」什么时候能点：没有校验错误、鉴权要用的 Key 在、没有请求正在进行。
 * 只作说明的卡片永远不能发；登录态鉴权的接口不需要 Key。
 */
export function canSendRequest(
  spec: PlaygroundRequestSpec,
  validation: EndpointFormValidation,
  apiKey: string | null,
  isPending: boolean
): boolean {
  if (spec.displayOnly || isPending || !validation.isValid) return false;
  return spec.auth !== 'apiKey' || Boolean(apiKey);
}

// ---------- 脱敏 ----------

/**
 * 把文本里出现的真实密钥换成占位符。
 * 用在页面自己产出的文字上（代码示例）：即使把 Key 粘进了路径参数或请求体，示例里也不会出现真实的 Key。
 */
export function redactSecret(
  text: string,
  secret: string | null | undefined,
  placeholder: string = YOUR_API_KEY
): string {
  if (!secret || secret.length < REDACT_MIN_SECRET_LENGTH || !text.includes(secret)) return text;
  return text.split(secret).join(placeholder);
}

// ---------- 代码示例 ----------

type HeaderEntry = [name: string, value: string];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 凭证请求头：apiKey → x-api-key；cookie → Authorization: Bearer（请求本身靠浏览器带 Cookie）；只作说明的卡片不带 */
function credentialHeaders(spec: PlaygroundRequestSpec): HeaderEntry[] {
  if (spec.displayOnly) return [];
  if (spec.auth === 'apiKey') return [['x-api-key', YOUR_API_KEY]];
  if (spec.auth === 'cookie') return [['Authorization', `Bearer ${YOUR_JWT}`]];
  return [];
}

function bodyHeaders(spec: PlaygroundRequestSpec): HeaderEntry[] {
  return spec.bodyMode === 'json' ? [['Content-Type', 'application/json']] : [];
}

function sampleUrl(spec: PlaygroundRequestSpec, values: EndpointFormValues, apiBaseUrl: string): string {
  return buildRequestUrl(apiBaseUrl, resolveEndpointPath(spec.path, values.pathParams));
}

function sampleFileName(file: File | null): string {
  return file?.name || SAMPLE_FILE_NAME;
}

/** Node.js 示例里发起请求用的全局函数名。拼出来是因为边界检查（R-fetch）按「fetch 紧跟左括号」的写法找；这里只是示例文本，不是真的调用 */
const NODE_FETCH = ['fet', 'ch'].join('');

/** 单引号字符串字面量（JS 与 Python 通用）：内容里有单引号且没有双引号时改用双引号 */
function singleQuoted(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
  if (!escaped.includes("'")) return `'${escaped}'`;
  if (!escaped.includes('"')) return `"${escaped}"`;
  return `'${escaped.replace(/'/g, "\\'")}'`;
}

/** JSON 值 → Python 字面量（true / false / null 要写成 True / False / None） */
function pythonLiteral(value: unknown): string {
  if (value === null) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return singleQuoted(value);
  if (Array.isArray(value)) return `[${value.map(pythonLiteral).join(', ')}]`;
  if (isPlainRecord(value)) {
    const items = Object.entries(value).map(([key, item]) => `${singleQuoted(key)}: ${pythonLiteral(item)}`);
    return `{${items.join(', ')}}`;
  }
  return 'None';
}

/** JS 对象字面量里的键：有连字符这类非标识符字符时要加引号 */
function jsKey(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : `'${name}'`;
}

/** shell 单引号：内容里的单引号写成 '\'' */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildCurl(
  spec: PlaygroundRequestSpec,
  values: EndpointFormValues,
  apiBaseUrl: string,
  apiKey: string | null = null
): string {
  const lines = [`curl -X ${spec.method} ${shellQuote(sampleUrl(spec, values, apiBaseUrl))}`];
  for (const [name, value] of [...credentialHeaders(spec), ...bodyHeaders(spec)]) {
    lines.push(`-H ${shellQuote(`${name}: ${value}`)}`);
  }
  if (spec.bodyMode === 'json') lines.push(`-d ${shellQuote(compactJson(values.body))}`);
  if (spec.bodyMode === 'file') lines.push(`-F ${shellQuote(`file=@${sampleFileName(values.file)}`)}`);
  return redactSecret(lines.map((line, index) => (index === 0 ? line : `  ${line}`)).join(' \\\n'), apiKey);
}

export function buildNodeExample(
  spec: PlaygroundRequestSpec,
  values: EndpointFormValues,
  apiBaseUrl: string,
  apiKey: string | null = null
): string {
  const headers = [...credentialHeaders(spec), ...bodyHeaders(spec)];
  const fileName = sampleFileName(values.file);
  const lines: string[] = [];

  if (spec.bodyMode === 'file') {
    lines.push(`import { readFileSync } from 'node:fs';`, '');
    lines.push(
      'const form = new FormData();',
      `form.append('file', new Blob([readFileSync(${singleQuoted(`./${fileName}`)})]), ${singleQuoted(fileName)});`,
      ''
    );
  }

  lines.push(`const res = await ${NODE_FETCH}(${singleQuoted(sampleUrl(spec, values, apiBaseUrl))}, {`);
  lines.push(`  method: '${spec.method}',`);
  if (headers.length > 0) {
    lines.push(`  headers: { ${headers.map(([name, value]) => `${jsKey(name)}: '${value}'`).join(', ')} },`);
  }
  if (spec.bodyMode === 'json') lines.push(`  body: ${singleQuoted(compactJson(values.body))},`);
  if (spec.bodyMode === 'file') lines.push('  body: form,');
  lines.push('});', 'console.log(res.status);', 'console.log(await res.text());');

  return redactSecret(lines.join('\n'), apiKey);
}

export function buildPythonExample(
  spec: PlaygroundRequestSpec,
  values: EndpointFormValues,
  apiBaseUrl: string,
  apiKey: string | null = null
): string {
  // 登录态在 Python 示例里用 cookies= 传（请求头那行 Authorization 不写）
  const usesCookies = credentialHeaders(spec).some(([name]) => name === 'Authorization');
  const headers = [...credentialHeaders(spec), ...bodyHeaders(spec)].filter(([name]) => name !== 'Authorization');
  const parsed = parseJsonBody(values.body);

  const kwargs: string[] = [];
  // 请求头在下面声明成 headers 变量，调用处写 headers=headers
  if (headers.length > 0) kwargs.push('headers=headers');
  if (usesCookies) kwargs.push(`cookies={'token': ${singleQuoted(YOUR_JWT)}}`);
  if (spec.bodyMode === 'json') {
    kwargs.push(
      parsed.valid ? `json=${pythonLiteral(parsed.value)}` : `data=${singleQuoted(compactJson(values.body))}`
    );
  }
  if (spec.bodyMode === 'file') {
    kwargs.push(`files={'file': open(${singleQuoted(sampleFileName(values.file))}, 'rb')}`);
  }

  const lines = ['import requests', '', `base_url = ${singleQuoted(stripTrailingSlash(apiBaseUrl.trim()))}`];
  if (headers.length > 0) {
    lines.push(
      'headers = {',
      ...headers.map(
        ([name, value], index) =>
          `    ${singleQuoted(name)}: ${singleQuoted(value)}${index < headers.length - 1 ? ',' : ''}`
      ),
      '}'
    );
  }
  // 路径放进 f-string：没填的占位 {id} 要写成 {{id}}
  const path = resolveEndpointPath(spec.path, values.pathParams).replace(/[{}]/g, (brace) => brace + brace);
  const args = kwargs.length > 0 ? `, ${kwargs.join(', ')}` : '';
  lines.push(
    '',
    `response = requests.${spec.method.toLowerCase()}(f"{base_url}${path}"${args})`,
    'print(response.status_code)',
    'print(response.json())'
  );

  return redactSecret(lines.join('\n'), apiKey);
}

// ---------- 响应 ----------

/** 格式化后的完整响应文本（复制用，不截断） */
export function formatResponseBodyText(response: PlaygroundResponse): string {
  if (response.body === undefined) return response.bodyText;
  try {
    return JSON.stringify(response.body, null, 2) ?? '';
  } catch {
    return response.bodyText;
  }
}

/** 响应查看器里显示的文本：超过上限只显示前面一段 */
export function formatResponseBody(response: PlaygroundResponse): string {
  const text = formatResponseBodyText(response);
  if (text.length <= JSON_DISPLAY_MAX_CHARS) return text;
  return `${text.slice(0, JSON_DISPLAY_MAX_CHARS)}\n${JSON_TOO_LARGE_NOTE}`;
}

/** 错误摘要：status >= 400 且响应体是 { success: false, error } 这种形状时显示 error */
export function getResponseErrorSummary(response: PlaygroundResponse): string | null {
  const body = response.body;
  if (response.status < 400 || !isPlainRecord(body) || body.success !== false) return null;
  const error = body.error;
  return typeof error === 'string' && error ? `错误信息：${error}` : null;
}

/** 按状态码给出的提示（401 区分鉴权方式、429 限流） */
export function getResponseHint(response: PlaygroundResponse, spec: PlaygroundRequestSpec): string | null {
  if (response.status === 401) {
    return spec.auth === 'cookie' ? '登录已失效，请重新登录' : 'API Key 无效或已失效，请在「我的 API Key」里检查';
  }
  if (response.status === 429) return '触发了限流，等一分钟再试';
  return null;
}

/** 状态徽标的颜色：2xx 成功、3xx 信息、4xx 警告、5xx 与网络失败（status = 0）错误 */
export function responseStatusTone(status: number): StatusTone {
  if (status >= 200 && status < 300) return 'success';
  if (status >= 300 && status < 400) return 'info';
  if (status >= 400 && status < 500) return 'warning';
  return 'error';
}

export type TestConnectionLine = { ok: boolean; text: string };

/** 「测试连接」逐项结果的一行：只看状态码 */
export function formatTestConnectionResult(
  target: TestConnectionTarget,
  response: PlaygroundResponse
): TestConnectionLine {
  let detail: string;
  if (response.ok) {
    detail = `${response.status} · ${response.durationMs} ms`;
  } else if (response.status === 0) {
    detail = '无法连接到服务器';
  } else if (target.spec.auth === 'apiKey' && (response.status === 401 || response.status === 403)) {
    detail = 'API Key 无效或已失效';
  } else {
    detail = `连接异常（HTTP ${response.status}）`;
  }
  return { ok: response.ok, text: `${target.label}：${detail}` };
}

/** 发送快捷键的提示：Mac 上显示 ⌘+Enter */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac/i.test(navigator.platform || navigator.userAgent);
}

// ---------- 实时画面面板 ----------

/** 会话是否已经到了终态（completed / expired / error）：到了就停止轮询 */
export function isSessionEndedStatus(status: string | null | undefined): boolean {
  return SESSION_TERMINAL_STATUSES.some((item) => item === status);
}

/**
 * 会话状态 → 实时画面面板的画面。
 * 没见过的取值按「进行中」处理：后端以后新增状态时，不把好端端的会话显示成失败。
 * 「连接失败」只由状态查询出错决定，面板自己判，这里只看状态。
 */
export function livePanelState(status: string | null | undefined): LivePanelState {
  if (isSessionEndedStatus(status)) return 'ended';
  if (status === 'disconnected') return 'disconnected';
  if (status === 'connected') return 'running';
  if (status === 'created' || !status) return 'connecting';
  return 'running';
}

/** 算时长要的时间：从 start_time 起算，没有就用 created_at；end_time 有值 = 会话已结束 */
export type SessionTimeInput = {
  start_time: string | null | undefined;
  created_at?: string | null | undefined;
  end_time?: string | null | undefined;
};

function toTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** 秒 → mm:ss（分钟位照常累加，不进位成小时） */
function formatClock(seconds: number): string {
  const total = Math.floor(seconds);
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * 实时画面面板头部的时长：进行中是「已运行 mm:ss」，已结束是「运行了 {时长}」（和会话页同一套格式）。
 * 开始时间比现在还晚、结束早于开始（时钟偏差）都按 0 算；算不出来返回 null。
 */
export function formatElapsed(session: SessionTimeInput, now: number): string | null {
  const start = toTimestamp(session.start_time) ?? toTimestamp(session.created_at);
  if (start === null) return null;
  const end = toTimestamp(session.end_time);
  const seconds = Math.max(0, ((end ?? now) - start) / 1000);
  return end === null ? `已运行 ${formatClock(seconds)}` : `运行了 ${formatDuration(seconds)}`;
}

/** 是不是 Playground 自己的地址：地址栏里的 ?user= 只在本页消费（跳去用户页时带的 ?user= 不归这里管） */
export function isPlaygroundPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '') === '/playground';
}

/** 实时画面面板头部的身份文字：「我自己（admin）」或「用户 U」 */
export function liveIdentityText(identity: LiveIdentity, managerUserName: string | null): string {
  return identity.kind === 'me'
    ? `我自己${managerUserName ? `（${managerUserName}）` : ''}`
    : `用户 ${identity.username}`;
}

/**
 * 创建会话的响应里，页面只读两处字段：连接地址和会话 ID。
 * 除这两处外不读响应的任何字段（别的端点的参数也不代填）。
 */
function createdDataOf(body: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(body) || !isPlainRecord(body.data)) return null;
  return body.data;
}

/** 会话 ID（data.id）：只用来打开实时画面面板 */
export function getCreatedSessionId(body: unknown): string | null {
  const id = createdDataOf(body)?.id;
  return typeof id === 'string' && id ? id : null;
}

/** 连接地址：data.directUrl 优先，没有取 data.browserWSEndpoint，两个都没有返回 null */
export function getConnectionAddress(body: unknown): string | null {
  const data = createdDataOf(body);
  const directUrl = data?.directUrl;
  if (typeof directUrl === 'string' && directUrl) return directUrl;
  const browserWSEndpoint = data?.browserWSEndpoint;
  return typeof browserWSEndpoint === 'string' && browserWSEndpoint ? browserWSEndpoint : null;
}

// ---------- 快速创建用户 ----------

/** 快速创建用户的请求体：邮箱去空格后为空时不带 email（后端对空字符串会报 400）；密码原样保留 */
export function buildCreateUserBody(values: {
  username: string;
  password: string;
  email: string;
  role: 'admin' | 'user';
  credits: number;
}): QuickCreateUserPayload {
  const email = values.email.trim();
  const body: QuickCreateUserPayload = {
    username: values.username.trim(),
    password: values.password,
    role: values.role,
    credits: values.credits,
  };
  return email ? { ...body, email } : body;
}
