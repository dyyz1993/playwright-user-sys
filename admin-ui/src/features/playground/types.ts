/** 端点目录里用到的方法 */
export type PlaygroundMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** 鉴权方式：apiKey = 请求头 x-api-key；cookie = 靠浏览器自动带的同源 Cookie */
export type PlaygroundAuth = 'apiKey' | 'cookie';

/** 凭证带法：端点目录只用前两种；none 给「测试连接」里不带凭证的两项 */
export type PlaygroundCredential = PlaygroundAuth | 'none';

/** 请求体：没有 / JSON 文本 / 文件（字段名 file） */
export type PlaygroundBodyMode = 'none' | 'json' | 'file';

export type PlaygroundGroup = 'auth' | 'sessions' | 'me' | 'files';

export type PlaygroundEndpointParam = {
  name: string;
  label: string;
  placeholder: string;
};

export type PlaygroundEndpoint = {
  /** 稳定的唯一标识，进 URL */
  id: string;
  group: PlaygroundGroup;
  method: PlaygroundMethod;
  /** 路径参数写成 {id} */
  path: string;
  /** 列表里的一行名称 */
  summary: string;
  /** 面板顶部的说明 */
  description: string;
  /** apiKey = 带 x-api-key；cookie = 靠当前登录态 */
  auth: PlaygroundAuth;
  bodyMode: PlaygroundBodyMode;
  params: PlaygroundEndpointParam[];
  /** JSON 请求体的默认文本；没有请求体时为空串 */
  bodySample: string;
  /** 面板顶部的提醒（限流、不可逆等），没有就给空串 */
  note: string;
  /** true = 只作说明的卡片：面板不显示「发送请求」 */
  displayOnly?: boolean;
  /** 请求体下方的一行字段提示，没有就不显示 */
  bodyHint?: string;
};

/** 发请求需要的最小描述：目录里的端点，或「测试连接」的三个目标 */
export type PlaygroundRequestSpec = {
  /** 来自端点目录时带上目录里的 id */
  id?: string;
  method: PlaygroundMethod;
  path: string;
  auth: PlaygroundCredential;
  bodyMode: PlaygroundBodyMode;
  displayOnly?: boolean;
};

export type PlaygroundRequestInput = {
  spec: PlaygroundRequestSpec;
  apiBaseUrl: string;
  /** auth = apiKey 时必填；只放进请求头，不进返回结果、不写日志 */
  apiKey?: string | null;
  /** 路径参数：参数名 → 值 */
  pathParams?: Record<string, string>;
  /** bodyMode = json 时的请求体文本 */
  body?: string;
  /** bodyMode = file 时选中的文件 */
  file?: File | null;
};

export type PlaygroundResponse = {
  /** 2xx 为 true */
  ok: boolean;
  /** 网络失败为 0 */
  status: number;
  statusText: string;
  durationMs: number;
  /** 响应文本的字节数 */
  sizeBytes: number;
  /** 原始响应文本 */
  bodyText: string;
  /** 能解析成 JSON 就是解析结果，否则是 undefined */
  body: unknown;
  /** 网络错误时的说明；没有就给空串 */
  errorText: string;
  /** 是否被用户取消 */
  cancelled: boolean;
};

/** 端点面板的参数表单 */
export type EndpointFormValues = {
  /** 路径参数：参数名 → 输入值 */
  pathParams: Record<string, string>;
  /** JSON 请求体文本 */
  body: string;
  /** file 模式选中的文件 */
  file: File | null;
};

/** 实时画面面板的五种画面（由会话状态推出） */
export type LivePanelState = 'connecting' | 'running' | 'disconnected' | 'ended' | 'failed';

/** 快速创建会话的创建身份：'me' = 当前管理员自己；数字 = 替这个 ID 的用户创建 */
export type SessionIdentity = 'me' | number;

/** 实时画面面板里那个会话的身份：创建动作带过来的上下文，不从响应里读 */
export type LiveIdentity = { kind: 'me' } | { kind: 'user'; id: number; username: string };

/** 快速创建用户的请求体（请求由对话框的使用者发） */
export type QuickCreateUserPayload = {
  username: string;
  password: string;
  role: 'admin' | 'user';
  email?: string;
  credits: number;
};

/** 「测试连接」里的一项 */
export type TestConnectionTarget = {
  id: string;
  /** 结果行里冒号前面的名字，例如「API 根 /api」 */
  label: string;
  spec: PlaygroundRequestSpec;
};
