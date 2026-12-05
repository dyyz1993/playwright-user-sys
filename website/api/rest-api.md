# REST API 参考

Base URL: `http://localhost:3000/api`

## 认证方式

接口需要认证时，通过 Header 传递：

```bash
# Bearer Token
Authorization: Bearer <JWT_TOKEN>

# 或 API Key
x-api-key: <API_KEY>
```

## 参数校验约定

所有接口的入参都由 Zod schema 校验，不合法时统一返回 **400**：

```json
{ "success": false, "error": "请求参数验证失败: ..." }
```

路由层先校验（文案以「请求参数验证失败」开头，未知字段会点名字），handler 里再按业务规则校验（文案以「无效的请求数据」开头）。

路径里的资源 ID 有格式要求，格式不对直接 400，不会再去查库：

| 资源 | 格式 | 示例 |
|------|------|------|
| 会话 `:id` | uuid | `3f2504e0-4f89-41d3-9a0c-0305e82c3301` |
| 机器 `:id` | 字母、数字、`-`、`_`，1~64 位 | `machine-1` |
| 用户 `:id` | 正整数 | `42` |

格式正确但不存在时才返回 404。

## 接口列表

### Auth 认证

#### 登录

```http
POST /api/auth/login
Content-Type: application/json

{
  "username": "admin",
  "password": "admin123"
}
```

**响应：**

```json
{
  "success": true,
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIs...",
    "user": {
      "id": 1,
      "username": "admin",
      "role": "admin",
      "credits": 1000
    }
  }
}
```

#### 注册

```http
POST /api/auth/register
Content-Type: application/json

{
  "username": "newuser",
  "password": "password123"
}
```

### Users 用户管理

需要管理员权限。

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/users` | 获取用户列表（分页） |
| `GET` | `/api/users/:id` | 获取用户详情 |
| `PUT` | `/api/users/:id` | 更新用户信息 |
| `DELETE` | `/api/users/:id` | 删除用户 |
| `PUT` | `/api/users/me` | 更新自己的资料（`email`、`webhook_url`） |
| `PUT` | `/api/users/me/password` | 修改自己的密码 |

**个人资料与密码**（普通用户）：

- `PUT /api/users/me`：`email` 必须是合法邮箱；`webhook_url` 必须是 http(s) 地址、最长 255 个字符。两个框传空串或 `null` 表示清空
- `PUT /api/users/me/password`：`current_password` 不能为空；`new_password` 要求 8~100 位且同时包含大小写字母和数字

**获取用户列表：**

```bash
curl -H "Authorization: Bearer <TOKEN>" \
  "http://localhost:3000/api/users?page=1&limit=10"
```

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "id": 1,
        "username": "admin",
        "role": "admin",
        "credits": 1000,
        "created_at": "2024-01-01T00:00:00Z"
      }
    ],
    "total": 1,
    "page": 1,
    "limit": 10
  }
}
```

### Sessions 会话管理

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/sessions` | 创建浏览器会话 |
| `GET` | `/api/sessions` | 获取会话列表 |
| `GET` | `/api/sessions/:id` | 获取会话详情 |
| `POST` | `/api/sessions/:id/release` | 释放会话 |
| `GET` | `/api/sessions/:id/screenshot` | 获取会话截图 |
| `POST` | `/api/sessions/:id/upload-url` | 让 machine 下载文件并注入到文件输入框 |
| `POST` | `/api/sessions/:id/inject-file` | 把 machine 上已有的文件注入到文件输入框 |

列表接口的 `page` / `limit` / `sort` / `order` 不合法时回落默认值（不报错）；`status` 参数目前不生效（model 不支持按状态过滤）。
`upload-url` 的 `downloadTimeout` 限定 1000~600000 毫秒，缺省 60000。
`screenshot` 会先让 machine 现截一张图（最多等 3 秒）再返回；触发实时截图失败时不影响返回已有的截图，会话从没有过截图则返回 404。
会话结束的原因：客户端连续 `SESSION_ACTIVITY_TIMEOUT` 没有发来任何数据消息、或者资源紧张时被提前回收的会话，状态是 `expired`，详情里的 `error_message` 写着原因（`idle_timeout` / `resource_pressure`）；之后拿这个 `sessionId` 连 WebSocket 会返回 410，需要重新创建会话。

#### 创建会话

```http
POST /api/sessions
Authorization: Bearer <TOKEN>
Content-Type: application/json

{
  "viewport": { "width": 1280, "height": 720 },
  "timezone": "Asia/Shanghai",
  "proxyBypass": "localhost,127.0.0.1,.example.com",
  "browserArgs": ["--site-per-process", "--isolate-origins=*"]
}
```

**请求体字段（都可选，直接放在顶层，不要包在 `options` 里）：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `viewport` | `{ width, height }` | 视口尺寸，正整数，单边最大 10000 |
| `userAgent` | `string` | 自定义 UA |
| `proxy` | `string` | 代理地址，如 `http://user:pass@host:port` |
| `proxyBypass` | `string` | 不走代理的地址列表（Chromium 的 `--proxy-bypass-list`），逗号分隔 |
| `timezone` | `string` | IANA 时区名（如 `Asia/Shanghai`），作用于整个会话：主页和之后新开的页面 |
| `browserArgs` | `string[]` | 追加到 Chromium 启动命令行的参数，最多 20 个，**只放行白名单**（见下） |
| `args` | `string[]` | `browserArgs` 的别名，规则完全相同；两个同时传会返回 400 |
| `storageState` | `object` | `{ cookies: [...], origins: [...] }`，可直接传 Puppeteer / Playwright 导出的内容 |
| `storageStatePath` | `string` | machine 上的 storageState 文件路径，只能位于数据目录或系统临时目录内 |
| `sharedUserData` | `boolean` | 同一用户共享用户数据目录（保持登录状态） |

::: tip 严格模式
请求体顶层是严格的：传了上表之外的字段（拼错的、或者接口还不支持的）会直接返回 **400**，并在文案里点名字段，
不会被悄悄丢掉。嵌套对象（`storageState` 里的 cookie 等）保持宽松，Puppeteer / Playwright 导出里的 `priority`、`sameParty` 等字段可以直接带着。

接口**不支持** `url` 字段（打开网址请在连上浏览器后自己导航）；以前带着它会被静默忽略，现在会返回 400。
:::

::: warning 已移除的字段
`userDataDir` 不再接受（返回 400）。用户数据目录只由服务端按用户和会话推导——关闭会话时服务端会递归删除该目录，
所以不能让调用方指定路径。需要跨会话保留数据请用 `sharedUserData: true`。
:::

**`browserArgs` 白名单**（完整列表见 `src/shared/validation/browser-args.ts`）：

- 整字匹配：`--site-per-process`、`--disable-site-isolation-trials`、`--disable-web-security`、`--disable-gpu`、
  `--mute-audio`、`--ignore-certificate-errors`、`--js-flags=--jitless` 等
- 带值（值需匹配格式）：`--isolate-origins=<origins>`、`--lang=<语言标签>`、`--enable-features=<列表>`、
  `--disable-features=<列表>`、`--touch-events=enabled|disabled`、`--autoplay-policy=<策略>`
- 能改调试端口、读写宿主路径、拉起子进程、关沙箱的参数一律拒绝（`--remote-debugging-port`、`--user-data-dir`、
  `--load-extension`、`--gpu-launcher`、`--no-sandbox` 等）；代理、UA、窗口大小请用各自的专用字段

**响应：**

```json
{
  "success": true,
  "data": {
    "id": "sess_abc123",
    "status": "active",
    "browserWSEndpoint": "ws://host:port/devtools/browser/...",
    "directUrl": "ws://host:8082/ws/proxy?session=sess_abc123",
    "viewerUrl": "http://host:3000/viewer/sess_abc123",
    "machine_id": "machine-1",
    "created_at": "2024-01-01T00:00:00Z"
  }
}
```

**暂时不可用（`503`）：** 下面几种情况回 `503` 并带 `Retry-After` 响应头（单位秒），表示等一会儿重试就行，不是请求写错了：

| 场景 | `error` 文案 | `Retry-After` |
|------|-------------|---------------|
| 所有机器的并发槽都已满，且没有可回收的空闲会话 | `所有机器并发已满，请稍后再试` | `30` |
| 当前没有在线的机器 | `当前没有在线的机器，请稍后再试` | `30` |
| 有容量的机器 CPU 或内存压力全部超过阈值 | `所有 N 台有容量的机器都过载，请稍后再试: <机器和原因>` | `30` |
| 所有机器都在启动失败熔断冷却中 | `所有机器都在启动失败熔断冷却中，约 N 秒后重试` | 距最早一台冷却结束的秒数 |

```http
HTTP/1.1 503 Service Unavailable
Retry-After: 30
```

```json
{
  "success": false,
  "error": "所有机器并发已满，请稍后再试"
}
```

并发槽全满时，服务端会先尝试回收 1 个空闲会话（客户端连续 `SESSION_IDLE_RECLAIM_MIN_MS` 没有发来任何数据消息的会话，空闲最久的先来）再放行，回收不到才回 503；正在使用的会话不会被回收。过载拒绝和提前回收的开关见[环境变量](../deploy/environment-variables.md)。

#### 释放会话

```http
POST /api/sessions/:id/release
Authorization: Bearer <TOKEN>
```

```json
{
  "success": true,
  "data": {
    "id": "sess_abc123",
    "status": "released",
    "duration": 120.5
  }
}
```

### Credits 积分管理

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/credits/balance` | 查询积分余额 |
| `POST` | `/api/credits/recharge` | 积分充值（管理接口） |
| `GET` | `/api/credits/history` | 积分变动记录 |

### Machines 机器管理

需要管理员权限。

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/machines` | 获取机器列表 |
| `GET` | `/api/machines/:id` | 获取机器详情 |
| `POST` | `/api/machines/:id/disable` | 禁用机器 |
| `POST` | `/api/machines/cleanup` | 清理长时间未活动的离线机器（`daysThreshold` 1~365，缺省 30） |

```json
{
  "success": true,
  "data": [
    {
      "id": "machine-1",
      "status": "online",
      "host": "192.168.1.100",
      "port": 8082,
      "load": 3,
      "max_instances": 10,
      "last_heartbeat": "2024-01-01T00:00:00Z"
    }
  ]
}
```

### Files 文件管理

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/files/upload` | 上传文件（管理员；文件公开托管在 `/uploads/`，拒绝可执行脚本类扩展名） |
| `POST` | `/api/files/upload-temp` | 上传临时文件，供 CDP `DOM.setFileInputFiles` 使用（任意已认证用户，不限扩展名） |
| `POST` | `/api/files/upload-session` | 上传到某个会话的目录（表单字段 `sessionId` 必须是 uuid） |
| `POST` | `/api/files/cleanup-temp` | 清理过期临时文件（query `hours` 1~720，缺省 24） |
| `GET` | `/api/files/:id` | 下载文件 |
| `DELETE` | `/api/files/:id` | 删除文件 |

#### 上传文件

```http
POST /api/files/upload
Authorization: Bearer <TOKEN>
Content-Type: multipart/form-data

file: <binary>
```

```json
{
  "success": true,
  "data": {
    "id": "file_xyz789",
    "filename": "screenshot.png",
    "size": 102400,
    "url": "/api/files/file_xyz789"
  }
}
```
