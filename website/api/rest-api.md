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
| `POST` | `/api/files/upload` | 上传文件 |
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
