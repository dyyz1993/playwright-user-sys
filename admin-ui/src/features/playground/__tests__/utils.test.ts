import { describe, expect, it } from 'vitest';
import { getPlaygroundEndpoint, TEST_CONNECTION_TARGETS } from '../api';
import {
  JSON_DISPLAY_MAX_CHARS,
  JSON_TOO_LARGE_NOTE,
  NETWORK_ERROR_TEXT,
  SESSION_TERMINAL_STATUSES,
} from '../constants';
import type { EndpointFormValues, PlaygroundEndpoint, PlaygroundResponse } from '../types';
import {
  buildApiBaseUrl,
  buildCreateUserBody,
  buildCurl,
  buildNodeExample,
  buildPythonExample,
  buildRequestUrl,
  buildWsConnectUrl,
  canSendRequest,
  compactJson,
  defaultFormValues,
  formatElapsed,
  formatResponseBody,
  formatResponseBodyText,
  formatTestConnectionResult,
  getConnectionAddress,
  getCreatedSessionId,
  getResponseErrorSummary,
  getResponseHint,
  isPlaygroundPath,
  isSessionEndedStatus,
  liveIdentityText,
  livePanelState,
  parseJsonBody,
  redactSecret,
  resolveEndpointPath,
  responseStatusTone,
  toRequestInput,
  validateEndpointForm,
} from '../utils';

function endpoint(id: string): PlaygroundEndpoint {
  const found = getPlaygroundEndpoint(id);
  if (!found) throw new Error(`端点目录里没有 ${id}`);
  return found;
}

function target(id: string) {
  const found = TEST_CONNECTION_TARGETS.find((item) => item.id === id);
  if (!found) throw new Error(`测试连接里没有 ${id}`);
  return found;
}

function makeResponse(partial: Partial<PlaygroundResponse> = {}): PlaygroundResponse {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    durationMs: 12,
    sizeBytes: 15,
    bodyText: '{"success":true}',
    body: { success: true },
    errorText: '',
    cancelled: false,
    ...partial,
  };
}

function values(patch: Partial<EndpointFormValues> = {}): EndpointFormValues {
  return { pathParams: {}, body: '', file: null, ...patch };
}

const BASE = 'https://console.example.com';

describe('buildApiBaseUrl', () => {
  it('managerUrl 为空时用当前站点的 origin', () => {
    expect(buildApiBaseUrl(null, BASE)).toBe(BASE);
    expect(buildApiBaseUrl(undefined, BASE)).toBe(BASE);
    expect(buildApiBaseUrl('', BASE)).toBe(BASE);
    expect(buildApiBaseUrl('   ', BASE)).toBe(BASE);
  });

  it('managerUrl 是 host[:port] 时补上当前页面的协议', () => {
    expect(buildApiBaseUrl('api.example.com:3000', 'https://console.example.com')).toBe('https://api.example.com:3000');
    expect(buildApiBaseUrl('api.example.com:3000', 'http://console.example.com')).toBe('http://api.example.com:3000');
  });

  it('managerUrl 自带协议或末尾斜杠时只取主机部分，协议以页面为准', () => {
    expect(buildApiBaseUrl('https://api.example.com/', 'http://console.example.com')).toBe('http://api.example.com');
    expect(buildApiBaseUrl('wss://api.example.com/', 'https://console.example.com')).toBe('https://api.example.com');
  });

  it('origin 带末尾斜杠时不带进结果；origin 解析不了时按 https', () => {
    expect(buildApiBaseUrl(null, 'https://console.example.com/')).toBe(BASE);
    expect(buildApiBaseUrl('api.example.com', 'not a url')).toBe('https://api.example.com');
  });
});

describe('buildWsConnectUrl', () => {
  it('把开头的 http 换成 ws，末尾加 /ws/connect', () => {
    expect(buildWsConnectUrl('https://api.example.com:3000')).toBe('wss://api.example.com:3000/ws/connect');
    expect(buildWsConnectUrl('http://console.example.com')).toBe('ws://console.example.com/ws/connect');
    expect(buildWsConnectUrl('wss://console.example.com')).toBe('wss://console.example.com/ws/connect');
  });

  it('基地址带末尾斜杠时不会出现双斜杠', () => {
    expect(buildWsConnectUrl('https://console.example.com/')).toBe('wss://console.example.com/ws/connect');
  });
});

describe('buildRequestUrl', () => {
  it('基地址与路径直接拼接，基地址末尾的斜杠不影响结果', () => {
    expect(buildRequestUrl(BASE, '/api/sessions')).toBe('https://console.example.com/api/sessions');
    expect(buildRequestUrl(`${BASE}/`, '/api/sessions')).toBe('https://console.example.com/api/sessions');
  });
});

describe('resolveEndpointPath', () => {
  it('没有给值时保留 {name} 占位', () => {
    expect(resolveEndpointPath('/api/sessions/{id}')).toBe('/api/sessions/{id}');
    expect(resolveEndpointPath('/api/sessions/{id}', {})).toBe('/api/sessions/{id}');
    expect(resolveEndpointPath('/api/sessions/{id}', { id: '   ' })).toBe('/api/sessions/{id}');
  });

  it('填了值就裁掉首尾空格并做 URL 编码', () => {
    expect(resolveEndpointPath('/api/sessions/{id}', { id: ' 7f3c2a ' })).toBe('/api/sessions/7f3c2a');
    expect(resolveEndpointPath('/api/sessions/{id}', { id: 'a b/c?d' })).toBe('/api/sessions/a%20b%2Fc%3Fd');
  });

  it('同名的多个占位都替换，多余的参数忽略', () => {
    expect(resolveEndpointPath('/api/x/{id}/y/{id}', { id: '1', other: '2' })).toBe('/api/x/1/y/1');
  });
});

describe('parseJsonBody', () => {
  it('合法 JSON 返回解析结果（对象、数组、null 都算合法）', () => {
    expect(parseJsonBody('{"a":1}')).toEqual({ valid: true, value: { a: 1 } });
    expect(parseJsonBody('null')).toEqual({ valid: true, value: null });
    expect(parseJsonBody('[1,2]')).toEqual({ valid: true, value: [1, 2] });
    expect(parseJsonBody('  "文本"  ')).toEqual({ valid: true, value: '文本' });
  });

  it.each(['', '   ', '{', '{"a":}', 'undefined', '{a:1}'])('不是合法 JSON（%s）', (text) => {
    expect(parseJsonBody(text)).toEqual({ valid: false });
  });
});

describe('defaultFormValues', () => {
  it('路径参数给空串，请求体给目录里的默认文本，文件为空', () => {
    expect(defaultFormValues(endpoint('session-get'))).toEqual({ pathParams: { id: '' }, body: '', file: null });
    expect(defaultFormValues(endpoint('session-create'))).toEqual({ pathParams: {}, body: '{}', file: null });
    expect(defaultFormValues(endpoint('file-upload'))).toEqual({ pathParams: {}, body: '', file: null });
  });
});

describe('validateEndpointForm', () => {
  it('没有参数的端点默认就合法', () => {
    expect(validateEndpointForm(endpoint('auth-verify'), values())).toEqual({
      paramErrors: {},
      bodyError: null,
      fileError: null,
      isValid: true,
    });
  });

  it('路径参数留空时报「请填写{label}」，填了就通过', () => {
    const empty = validateEndpointForm(endpoint('session-get'), values({ pathParams: { id: ' ' } }));
    expect(empty.paramErrors).toEqual({ id: '请填写会话 ID' });
    expect(empty.isValid).toBe(false);

    const filled = validateEndpointForm(endpoint('session-get'), values({ pathParams: { id: 'abc' } }));
    expect(filled.paramErrors).toEqual({});
    expect(filled.isValid).toBe(true);
  });

  it('JSON 请求体不合法时报「请求体不是合法的 JSON」', () => {
    const broken = validateEndpointForm(endpoint('session-create'), values({ body: '{"a":' }));
    expect(broken.bodyError).toBe('请求体不是合法的 JSON');
    expect(broken.isValid).toBe(false);

    expect(validateEndpointForm(endpoint('session-create'), values({ body: '{ }' })).isValid).toBe(true);
  });

  it('文件模式没选文件时不合法并提示「未选择文件」', () => {
    const empty = validateEndpointForm(endpoint('file-upload'), values());
    expect(empty.fileError).toBe('未选择文件');
    expect(empty.isValid).toBe(false);

    const picked = validateEndpointForm(
      endpoint('file-upload'),
      values({ file: new File(['hello'], 'a.txt', { type: 'text/plain' }) })
    );
    expect(picked.fileError).toBeNull();
    expect(picked.isValid).toBe(true);
  });
});

describe('toRequestInput', () => {
  it('路径参数原样透传；json 模式带请求体文本，file 模式带文件，其它模式不带', () => {
    const file = new File(['x'], 'a.txt', { type: 'text/plain' });

    expect(toRequestInput(endpoint('session-get'), values({ pathParams: { id: '7' } }), BASE, 'k')).toEqual({
      spec: endpoint('session-get'),
      apiBaseUrl: BASE,
      apiKey: 'k',
      pathParams: { id: '7' },
      body: undefined,
      file: null,
    });
    expect(toRequestInput(endpoint('session-create'), values({ body: '{"a":1}' }), BASE, null)).toMatchObject({
      apiKey: null,
      body: '{"a":1}',
      file: null,
    });
    expect(toRequestInput(endpoint('file-upload'), values({ file }), BASE, 'k')).toMatchObject({
      body: undefined,
      file,
    });
  });
});

describe('canSendRequest', () => {
  it('校验通过、有 Key、没有进行中的请求时才能发', () => {
    const valid = validateEndpointForm(endpoint('auth-verify'), values());
    expect(canSendRequest(endpoint('auth-verify'), valid, 'k', false)).toBe(true);
    expect(canSendRequest(endpoint('auth-verify'), valid, 'k', true)).toBe(false);
    expect(canSendRequest(endpoint('auth-verify'), valid, null, false)).toBe(false);
  });

  it('登录态鉴权不需要 Key；有校验错误不能发；只作说明的卡片永远不能发', () => {
    const cookieValid = validateEndpointForm(endpoint('file-list'), values());
    expect(canSendRequest(endpoint('file-list'), cookieValid, null, false)).toBe(true);

    const paramMissing = validateEndpointForm(endpoint('session-get'), values());
    expect(canSendRequest(endpoint('session-get'), paramMissing, 'k', false)).toBe(false);

    const loginValid = validateEndpointForm(endpoint('auth-login'), defaultFormValues(endpoint('auth-login')));
    expect(canSendRequest(endpoint('auth-login'), loginValid, 'k', false)).toBe(false);
  });
});

describe('compactJson', () => {
  it('合法 JSON 压成一行', () => {
    expect(compactJson('{\n  "timezone": "Asia/Shanghai",\n  "viewport": { "width": 1280, "height": 720 }\n}')).toBe(
      '{"timezone":"Asia/Shanghai","viewport":{"width":1280,"height":720}}'
    );
  });

  it('不合法的 JSON 只去掉换行（LF 与 CRLF），其余字符原样保留', () => {
    expect(compactJson('{\n  "a": ')).toBe('{"a": ');
    expect(compactJson('{\r\n  "a": 1,\r\n}')).toBe('{"a": 1,}');
  });

  it('带换行的合法 JSON 照样压成一行', () => {
    expect(compactJson('{\r\n  "a": 1\r\n}')).toBe('{"a":1}');
  });
});

describe('buildCurl', () => {
  it('apiKey 鉴权、没有请求体：只有一行 x-api-key 请求头', () => {
    expect(buildCurl(endpoint('auth-verify'), values(), BASE)).toBe(
      ["curl -X GET 'https://console.example.com/api/auth/verify' \\", "  -H 'x-api-key: YOUR_API_KEY'"].join('\n')
    );
  });

  it('JSON 请求体：加 Content-Type，请求体压成一行', () => {
    const sample = buildCurl(
      endpoint('session-create'),
      values({ body: '{\n  "timezone": "Asia/Shanghai",\n  "viewport": { "width": 1280, "height": 720 }\n}' }),
      BASE
    );
    expect(sample).toBe(
      [
        "curl -X POST 'https://console.example.com/api/sessions' \\",
        "  -H 'x-api-key: YOUR_API_KEY' \\",
        "  -H 'Content-Type: application/json' \\",
        '  -d \'{"timezone":"Asia/Shanghai","viewport":{"width":1280,"height":720}}\'',
      ].join('\n')
    );
  });

  it('路径参数替换进地址并做 URL 编码', () => {
    expect(buildCurl(endpoint('session-get'), values({ pathParams: { id: 'a b/c' } }), BASE)).toBe(
      ["curl -X GET 'https://console.example.com/api/sessions/a%20b%2Fc' \\", "  -H 'x-api-key: YOUR_API_KEY'"].join(
        '\n'
      )
    );
  });

  it('登录态鉴权：示例里写 Authorization: Bearer YOUR_JWT', () => {
    expect(buildCurl(endpoint('me-put'), values({ body: '{}' }), BASE)).toBe(
      [
        "curl -X PUT 'https://console.example.com/api/users/me' \\",
        "  -H 'Authorization: Bearer YOUR_JWT' \\",
        "  -H 'Content-Type: application/json' \\",
        "  -d '{}'",
      ].join('\n')
    );
  });

  it('文件上传：-F file=@文件名，不设 Content-Type', () => {
    expect(buildCurl(endpoint('file-upload'), values({ file: new File(['x'], 'report.pdf') }), BASE)).toBe(
      [
        "curl -X POST 'https://console.example.com/api/files/upload' \\",
        "  -H 'Authorization: Bearer YOUR_JWT' \\",
        "  -F 'file=@report.pdf'",
      ].join('\n')
    );
    expect(buildCurl(endpoint('file-upload'), values(), BASE).endsWith("  -F 'file=@example.png'")).toBe(true);
  });

  it("请求体里的单引号转义成 '\\''", () => {
    const sample = buildCurl(endpoint('session-create'), values({ body: `{"note":"it's"}` }), BASE);
    expect(sample.endsWith(`  -d '{"note":"it'\\''s"}'`)).toBe(true);
  });

  it('只作说明的登录卡片：不带凭证头，请求体用占位符', () => {
    expect(buildCurl(endpoint('auth-login'), defaultFormValues(endpoint('auth-login')), BASE)).toBe(
      [
        "curl -X POST 'https://console.example.com/api/auth/login' \\",
        "  -H 'Content-Type: application/json' \\",
        '  -d \'{"username":"YOUR_USERNAME","password":"YOUR_PASSWORD"}\'',
      ].join('\n')
    );
  });

  it('示例里不出现真实 API Key（粘进请求体也换成占位符）', () => {
    const sample = buildCurl(
      endpoint('session-create'),
      values({ body: '{"note":"sk-real-1234567890"}' }),
      BASE,
      'sk-real-1234567890'
    );
    expect(sample).toContain(`-d '{"note":"YOUR_API_KEY"}'`);
    expect(sample).not.toContain('sk-real-1234567890');
  });
});

describe('buildNodeExample', () => {
  it('apiKey + JSON 请求体：原生 fetch，请求头按规则增减', () => {
    expect(buildNodeExample(endpoint('session-create'), values({ body: '{}' }), BASE)).toBe(
      [
        "const res = await fetch('https://console.example.com/api/sessions', {",
        "  method: 'POST',",
        "  headers: { 'x-api-key': 'YOUR_API_KEY', 'Content-Type': 'application/json' },",
        "  body: '{}',",
        '});',
        'console.log(res.status);',
        'console.log(await res.text());',
      ].join('\n')
    );
  });

  it('没有请求体的端点不输出 body', () => {
    expect(buildNodeExample(endpoint('auth-verify'), values(), BASE)).not.toContain('body:');
  });

  it('登录态鉴权写 Authorization: Bearer YOUR_JWT', () => {
    const sample = buildNodeExample(endpoint('me-put'), values({ body: '{}' }), BASE);
    expect(sample).toContain("  headers: { Authorization: 'Bearer YOUR_JWT', 'Content-Type': 'application/json' },");
  });

  it('文件上传：readFileSync + FormData，不设 Content-Type', () => {
    expect(buildNodeExample(endpoint('file-upload'), values({ file: new File(['x'], 'report.pdf') }), BASE)).toBe(
      [
        "import { readFileSync } from 'node:fs';",
        '',
        'const form = new FormData();',
        "form.append('file', new Blob([readFileSync('./report.pdf')]), 'report.pdf');",
        '',
        "const res = await fetch('https://console.example.com/api/files/upload', {",
        "  method: 'POST',",
        "  headers: { Authorization: 'Bearer YOUR_JWT' },",
        '  body: form,',
        '});',
        'console.log(res.status);',
        'console.log(await res.text());',
      ].join('\n')
    );
  });

  it('只作说明的登录卡片不带凭证头', () => {
    const sample = buildNodeExample(endpoint('auth-login'), defaultFormValues(endpoint('auth-login')), BASE);
    expect(sample).toContain("  headers: { 'Content-Type': 'application/json' },");
    expect(sample).not.toContain('YOUR_JWT');
  });

  it('示例里不出现真实 API Key', () => {
    const sample = buildNodeExample(
      endpoint('session-get'),
      values({ pathParams: { id: 'sk-real-1234567890' } }),
      BASE,
      'sk-real-1234567890'
    );
    expect(sample).toContain('https://console.example.com/api/sessions/YOUR_API_KEY');
    expect(sample).not.toContain('sk-real-1234567890');
  });
});

describe('buildPythonExample', () => {
  it('apiKey + JSON 请求体：requests.<method>，json= 是 Python 字面量', () => {
    expect(buildPythonExample(endpoint('session-create'), values({ body: '{}' }), BASE)).toBe(
      [
        'import requests',
        '',
        "base_url = 'https://console.example.com'",
        'headers = {',
        "    'x-api-key': 'YOUR_API_KEY',",
        "    'Content-Type': 'application/json'",
        '}',
        '',
        'response = requests.post(f"{base_url}/api/sessions", headers=headers, json={})',
        'print(response.status_code)',
        'print(response.json())',
      ].join('\n')
    );
  });

  it('true / false / null 转成 True / False / None，字符串按内容选引号', () => {
    const body = '{"sharedUserData":true,"note":"it\'s","list":[1,"a",null],"ratio":1.5,"nested":{"x":[]}}';
    const sample = buildPythonExample(endpoint('session-create'), values({ body }), BASE);
    expect(sample).toContain(
      `json={'sharedUserData': True, 'note': "it's", 'list': [1, 'a', None], 'ratio': 1.5, 'nested': {'x': []}}`
    );
  });

  it('登录态鉴权用 cookies，不加请求头；没有请求体就不输出 json=', () => {
    expect(buildPythonExample(endpoint('file-list'), values(), BASE)).toBe(
      [
        'import requests',
        '',
        "base_url = 'https://console.example.com'",
        '',
        "response = requests.get(f\"{base_url}/api/files\", cookies={'token': 'YOUR_JWT'})",
        'print(response.status_code)',
        'print(response.json())',
      ].join('\n')
    );
  });

  it('文件上传：files=，不设 Content-Type', () => {
    expect(buildPythonExample(endpoint('file-upload'), values(), BASE)).toContain(
      "response = requests.post(f\"{base_url}/api/files/upload\", cookies={'token': 'YOUR_JWT'}, files={'file': open('example.png', 'rb')})"
    );
  });

  it('路径里的花括号在 f-string 里写成双花括号', () => {
    expect(buildPythonExample(endpoint('session-get'), values(), BASE)).toContain(
      'response = requests.get(f"{base_url}/api/sessions/{{id}}", headers=headers)'
    );
  });

  it('请求体不是合法 JSON 时按原始文本用 data= 发送', () => {
    const sample = buildPythonExample(endpoint('session-create'), values({ body: '{"a": ' }), BASE);
    expect(sample).toContain('data=\'{"a": \'');
  });

  it('只作说明的登录卡片不带 cookies', () => {
    const sample = buildPythonExample(endpoint('auth-login'), defaultFormValues(endpoint('auth-login')), BASE);
    expect(sample).toContain("json={'username': 'YOUR_USERNAME', 'password': 'YOUR_PASSWORD'}");
    expect(sample).not.toContain('cookies=');
  });
});

describe('formatResponseBody', () => {
  it('JSON 响应缩进 2 格', () => {
    expect(formatResponseBody(makeResponse())).toBe('{\n  "success": true\n}');
  });

  it('不是 JSON 的响应原样返回', () => {
    const html = makeResponse({ body: undefined, bodyText: '<html>ok</html>' });
    expect(formatResponseBody(html)).toBe('<html>ok</html>');
  });

  it('恰好等于上限时不截断', () => {
    const text = 'x'.repeat(JSON_DISPLAY_MAX_CHARS);
    expect(formatResponseBody(makeResponse({ body: undefined, bodyText: text }))).toBe(text);
  });

  it('超过上限时只显示前一段并追加说明；复制用的全文不截断', () => {
    const long = 'x'.repeat(JSON_DISPLAY_MAX_CHARS + 500);
    const response = makeResponse({ body: undefined, bodyText: long });
    expect(formatResponseBody(response)).toBe(`${'x'.repeat(JSON_DISPLAY_MAX_CHARS)}\n${JSON_TOO_LARGE_NOTE}`);
    expect(formatResponseBodyText(response)).toBe(long);
    expect(JSON_TOO_LARGE_NOTE).toBe('…（响应过大，只显示前 100000 个字符）');
  });
});

describe('getResponseErrorSummary', () => {
  it('status >= 400 且响应体是 { success: false, error } 时显示错误信息', () => {
    expect(
      getResponseErrorSummary(makeResponse({ ok: false, status: 404, body: { success: false, error: '会话不存在' } }))
    ).toBe('错误信息：会话不存在');
  });

  it('2xx、没有 error 字段、网络失败时都不显示', () => {
    expect(getResponseErrorSummary(makeResponse({ body: { success: false, error: 'x' } }))).toBeNull();
    expect(getResponseErrorSummary(makeResponse({ status: 500, body: { message: 'x' } }))).toBeNull();
    expect(
      getResponseErrorSummary(makeResponse({ status: 0, body: undefined, bodyText: '', errorText: NETWORK_ERROR_TEXT }))
    ).toBeNull();
  });
});

describe('getResponseHint', () => {
  it('401：apiKey 鉴权提示检查 Key，cookie 鉴权提示重新登录', () => {
    expect(getResponseHint(makeResponse({ status: 401 }), endpoint('auth-verify'))).toBe(
      'API Key 无效或已失效，请在「我的 API Key」里检查'
    );
    expect(getResponseHint(makeResponse({ status: 401 }), endpoint('file-list'))).toBe('登录已失效，请重新登录');
  });

  it('429 提示限流，其它状态码没有提示', () => {
    expect(getResponseHint(makeResponse({ status: 429 }), endpoint('auth-verify'))).toBe('触发了限流，等一分钟再试');
    expect(getResponseHint(makeResponse({ status: 500 }), endpoint('auth-verify'))).toBeNull();
    expect(getResponseHint(makeResponse(), endpoint('auth-verify'))).toBeNull();
  });
});

describe('responseStatusTone', () => {
  it.each([
    [200, 'success'],
    [204, 'success'],
    [301, 'info'],
    [404, 'warning'],
    [429, 'warning'],
    [500, 'error'],
    [0, 'error'],
  ])('%i → %s', (status, tone) => {
    expect(responseStatusTone(status)).toBe(tone);
  });
});

describe('redactSecret', () => {
  const secret = 'sk-real-1234567890';

  it('把文本里出现的密钥全部换成占位符', () => {
    expect(redactSecret(`a ${secret} b ${secret}`, secret)).toBe('a YOUR_API_KEY b YOUR_API_KEY');
    expect(redactSecret(`x-api-key: ${secret}`, secret)).toBe('x-api-key: YOUR_API_KEY');
    expect(redactSecret(`a ${secret}`, secret, '***')).toBe('a ***');
    expect(redactSecret('没有密钥的文本', secret)).toBe('没有密钥的文本');
  });

  it('没有密钥或密钥太短时原样返回（太短的串替换会把正常内容改坏）', () => {
    expect(redactSecret('a short', null)).toBe('a short');
    expect(redactSecret('a short', undefined)).toBe('a short');
    expect(redactSecret('a short', '')).toBe('a short');
    expect(redactSecret('abc abc', 'abc')).toBe('abc abc');
  });
});

describe('formatTestConnectionResult', () => {
  it('2xx：标签 + 状态码 + 耗时', () => {
    expect(formatTestConnectionResult(target('apiRoot'), makeResponse({ status: 200, durationMs: 12 }))).toEqual({
      ok: true,
      text: 'API 根 /api：200 · 12 ms',
    });
    expect(formatTestConnectionResult(target('apiKey'), makeResponse({ status: 204, durationMs: 3 }))).toEqual({
      ok: true,
      text: 'API Key 认证 /api/auth/verify：204 · 3 ms',
    });
  });

  it('verify 那一项 401 / 403 时写「API Key 无效或已失效」', () => {
    expect(formatTestConnectionResult(target('apiKey'), makeResponse({ ok: false, status: 401 }))).toEqual({
      ok: false,
      text: 'API Key 认证 /api/auth/verify：API Key 无效或已失效',
    });
    expect(formatTestConnectionResult(target('apiKey'), makeResponse({ ok: false, status: 403 }))).toEqual({
      ok: false,
      text: 'API Key 认证 /api/auth/verify：API Key 无效或已失效',
    });
  });

  it('其它状态码写「连接异常（HTTP {status}）」', () => {
    expect(formatTestConnectionResult(target('health'), makeResponse({ ok: false, status: 503 }))).toEqual({
      ok: false,
      text: '健康检查 /health：连接异常（HTTP 503）',
    });
    expect(formatTestConnectionResult(target('apiRoot'), makeResponse({ ok: false, status: 401 }))).toEqual({
      ok: false,
      text: 'API 根 /api：连接异常（HTTP 401）',
    });
  });

  it('网络失败（status = 0）写「无法连接到服务器」', () => {
    expect(
      formatTestConnectionResult(
        target('health'),
        makeResponse({ ok: false, status: 0, body: undefined, bodyText: '', errorText: NETWORK_ERROR_TEXT })
      )
    ).toEqual({ ok: false, text: '健康检查 /health：无法连接到服务器' });
  });
});

describe('buildCreateUserBody（快速创建用户的请求体）', () => {
  const form = { username: ' test_alice ', password: ' Ab c1 ', email: '   ', role: 'user' as const, credits: 0 };

  it('邮箱为空时不带 email；用户名去空格；密码原样保留', () => {
    expect(buildCreateUserBody(form)).toEqual({
      username: 'test_alice',
      password: ' Ab c1 ',
      role: 'user',
      credits: 0,
    });
  });

  it('填了邮箱时带上 email；角色和积分原样', () => {
    expect(buildCreateUserBody({ ...form, email: ' a@b.c ', role: 'admin', credits: 100 })).toEqual({
      username: 'test_alice',
      password: ' Ab c1 ',
      role: 'admin',
      credits: 100,
      email: 'a@b.c',
    });
  });
});

describe('isSessionEndedStatus', () => {
  it.each([...SESSION_TERMINAL_STATUSES])('终态 %s', (status) => {
    expect(isSessionEndedStatus(status)).toBe(true);
  });

  it.each(['created', 'connected', 'disconnected', 'paused', undefined, null, ''])('不是终态：%s', (status) => {
    expect(isSessionEndedStatus(status)).toBe(false);
  });
});

describe('livePanelState（会话状态 → 面板画面，AC-playground-78、87）', () => {
  it('created / 还没有状态 → connecting', () => {
    expect(livePanelState('created')).toBe('connecting');
    expect(livePanelState(undefined)).toBe('connecting');
    expect(livePanelState(null)).toBe('connecting');
    expect(livePanelState('')).toBe('connecting');
  });

  it('connected → running', () => {
    expect(livePanelState('connected')).toBe('running');
  });

  it('disconnected → disconnected', () => {
    expect(livePanelState('disconnected')).toBe('disconnected');
  });

  it.each(['completed', 'expired', 'error'])('%s → ended', (status) => {
    expect(livePanelState(status)).toBe('ended');
  });

  it('没见过的取值按进行中处理（后端新增状态时不把好端端的会话显示成失败）', () => {
    expect(livePanelState('paused')).toBe('running');
    expect(livePanelState('migrating')).toBe('running');
  });
});

describe('formatElapsed（头部的时长，AC-playground-74、78）', () => {
  const NOW = new Date(2026, 11, 9, 10, 0, 0).getTime();
  const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
  const seconds = (value: number) => value * 1000;

  it('进行中：从 start_time 到现在，mm:ss', () => {
    expect(formatElapsed({ start_time: at(-seconds(149)), end_time: null }, NOW)).toBe('已运行 02:29');
    expect(formatElapsed({ start_time: at(-seconds(3_725)), end_time: null }, NOW)).toBe('已运行 62:05');
    expect(formatElapsed({ start_time: at(0), end_time: null }, NOW)).toBe('已运行 00:00');
  });

  it('没有 start_time 时用 created_at', () => {
    expect(formatElapsed({ start_time: null, created_at: at(-seconds(5)), end_time: null }, NOW)).toBe('已运行 00:05');
  });

  it('已结束：算到 end_time，用会话页同一套时长格式', () => {
    const start_time = at(-seconds(125));
    expect(formatElapsed({ start_time, end_time: at(-seconds(5)) }, NOW)).toBe('运行了 2 分钟');
    expect(formatElapsed({ start_time: at(-seconds(45)), end_time: at(0) }, NOW)).toBe('运行了 45 秒');
    expect(formatElapsed({ start_time: at(-seconds(3_905)), end_time: at(-seconds(5)) }, NOW)).toBe(
      '运行了 1 小时 5 分'
    );
    expect(formatElapsed({ start_time: at(-seconds(3_600)), end_time: at(0) }, NOW)).toBe('运行了 1 小时');
  });

  it('开始时间比现在还晚（时钟偏差）按 0 算；结束早于开始也按 0 算', () => {
    expect(formatElapsed({ start_time: at(seconds(30)), end_time: null }, NOW)).toBe('已运行 00:00');
    expect(formatElapsed({ start_time: at(-seconds(10)), end_time: at(-seconds(50)) }, NOW)).toBe('运行了 0 秒');
  });

  it('没有开始时间、或时间无法解析时返回 null', () => {
    expect(formatElapsed({ start_time: null, created_at: null, end_time: null }, NOW)).toBeNull();
    expect(formatElapsed({ start_time: '', end_time: null }, NOW)).toBeNull();
    expect(formatElapsed({ start_time: 'not-a-date', end_time: null }, NOW)).toBeNull();
  });
});

describe('创建会话的响应：页面只读两处字段（AC-playground-64、82）', () => {
  it('getCreatedSessionId：只认 data.id 的非空字符串', () => {
    expect(getCreatedSessionId({ success: true, data: { id: 'abc' } })).toBe('abc');
    expect(getCreatedSessionId({ success: true, data: { id: '' } })).toBeNull();
    expect(getCreatedSessionId({ success: true, data: { id: 42 } })).toBeNull();
    expect(getCreatedSessionId({ success: true, data: {} })).toBeNull();
    expect(getCreatedSessionId({ success: true })).toBeNull();
    expect(getCreatedSessionId('abc')).toBeNull();
    expect(getCreatedSessionId(null)).toBeNull();
  });

  it('getConnectionAddress：directUrl 优先、没有取 browserWSEndpoint、都没有返回 null（AC-playground-64）', () => {
    expect(getConnectionAddress({ data: { directUrl: 'wss://a', browserWSEndpoint: 'ws://b' } })).toBe('wss://a');
    expect(getConnectionAddress({ data: { browserWSEndpoint: 'ws://b' } })).toBe('ws://b');
    expect(getConnectionAddress({ data: { directUrl: null, browserWSEndpoint: 'ws://b' } })).toBe('ws://b');
    expect(getConnectionAddress({ data: {} })).toBeNull();
    expect(getConnectionAddress({ data: { directUrl: '', browserWSEndpoint: '' } })).toBeNull();
  });

  it('响应不是对象、data 不是对象时都返回 null', () => {
    for (const body of [null, undefined, 'text', 42, [], { data: null }, { data: 'x' }, { data: [] }]) {
      expect(getCreatedSessionId(body)).toBeNull();
      expect(getConnectionAddress(body)).toBeNull();
    }
  });
});

describe('isPlaygroundPath（只在 Playground 自己的地址上消费地址栏里的 user）', () => {
  it('/playground 与带末尾斜杠的写法都算', () => {
    expect(isPlaygroundPath('/playground')).toBe(true);
    expect(isPlaygroundPath('/playground/')).toBe(true);
  });

  it('别的页面不算：从 Playground 跳去用户页时地址栏里的 ?user= 不归 Playground 管', () => {
    expect(isPlaygroundPath('/users')).toBe(false);
    expect(isPlaygroundPath('/sessions')).toBe(false);
    expect(isPlaygroundPath('/')).toBe(false);
    expect(isPlaygroundPath('')).toBe(false);
  });

  it('liveIdentityText：「我自己（admin）」/「用户 U」', () => {
    expect(liveIdentityText({ kind: 'me' }, 'admin')).toBe('我自己（admin）');
    expect(liveIdentityText({ kind: 'me' }, null)).toBe('我自己');
    expect(liveIdentityText({ kind: 'user', id: 7, username: 'zhangwei' }, 'admin')).toBe('用户 zhangwei');
  });
});
