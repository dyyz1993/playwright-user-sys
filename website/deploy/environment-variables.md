# 环境变量参考

## Server 服务器配置

| 变量 | 说明 | 必填 | 默认值 |
|------|------|------|--------|
| `PORT` | HTTP 服务端口 | 否 | `3000` |
| `HOST` | 监听地址 | 否 | `localhost` |
| `NODE_ENV` | 运行环境 | 否 | `development` |
| `GRPC_PORT` | gRPC 服务端口 | 否 | `50051` |
| `GRPC_AUTH_SECRET` | gRPC 共享密钥：配置后 gRPC 端口要求调用方在元数据 `x-grpc-auth` 里带同一个值；不配或留空则不鉴权。必须和所有 machine 配同一个值 | 否 | - |
| `PROXY_PORT` | 浏览器 WebSocket 代理端口 | 否 | `8081` |
| `MACHINE_MONITOR_INTERVAL` | 机器健康监控轮询间隔（毫秒） | 否 | `30000` |
| `SESSION_TIMEOUT` | **目前不生效**：manager 侧只解析并写进配置（秒），没有任何代码读取它。想调整会话回收，用 machine 侧的 `SESSION_ACTIVITY_TIMEOUT` / `DISCONNECTION_TIMEOUT`（见下） | 否 | `60` |
| `SESSION_CONNECT_TIMEOUT_MS` | 会话创建后等待客户端接入的超时（**毫秒**），超时仍未接入则结算为 `expired` 并释放并发槽；`0` 表示关闭。超时结算时按已占用时长计费，想减少用户损失就调小这个值 | 否 | `300000`（5 分钟） |
| `CORS_ORIGINS` | 允许的 CORS 来源，逗号分隔，空项忽略。未设置时：生产环境不放行任何来源，其它环境为 `http://localhost:3000`、`http://localhost:5173` | 否 | - |
| `HTTPS` | 是否启用 HSTS，只认 `true` / `false`，且只在 `NODE_ENV=production` 时生效 | 否 | `false` |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | 是否允许 webhook 发往内网 / 回环 / 链路本地 / 云元数据地址，只认 `true` / `false`。默认拦截（防 SSRF）；只有 webhook 消费者部署在内网时才设为 `true` | 否 | `false` |

## Database 数据库配置

| 变量 | 说明 | 必填 | 默认值 |
|------|------|------|--------|
| `DB_TYPE` | 数据库类型 (`sqlite`/`mysql`) | 否 | `sqlite` |
| `DB_NAME` | 数据库名 | 否 | `playwright_user_sys` |
| `DB_PATH` | SQLite 文件路径 | 仅 SQLite | `./data/db.sqlite` |
| `DB_HOST` | 数据库主机 | 仅 MySQL | `localhost` |
| `DB_PORT` | 数据库端口 | 仅 MySQL | `3306` |
| `DB_USER` | 数据库用户 | 仅 MySQL | `root` |
| `DB_PASSWORD` | 数据库密码 | 仅 MySQL | - |
| `DB_POOL_MIN` / `DB_POOL_MAX` | MySQL 连接池最小 / 最大连接数（非负整数，min ≤ max） | 否 | `2` / `10` |
| `DB_DRIVER` | SQLite 驱动（`better-sqlite3` / `node-sqlite`；`node-sqlite` 暂不可用，会回退到 `better-sqlite3`） | 否 | `better-sqlite3` |
| `DB_FILENAME` | SQLite 文件路径（`config/index.ts` 使用；和 `DB_PATH` 管同一件事，历史遗留） | 否 | `./data/playwright-user-sys.sqlite` |
| `TZ` | 进程时区，只影响 MySQL 连接的 `timezone` 参数（`UTC` 等价于 `+00:00`） | 否 | `+00:00` |

## Auth 认证配置

| 变量 | 说明 | 必填 | 默认值 |
|------|------|------|--------|
| `JWT_SECRET` | JWT 签名密钥（生产环境必填且 ≥32 字符） | 生产必填 | - |
| `JWT_EXPIRES_IN` | Token 过期时间 | 否 | `1d` |
| `ADMIN_USERNAME` | 管理员用户名 | 否 | `admin` |
| `ADMIN_PASSWORD` | 管理员密码 | **是** | - |

## Credits 积分配置

| 变量 | 说明 | 必填 | 默认值 |
|------|------|------|--------|
| `CREDIT_RATE` | 每秒积分消耗 | 否 | `1` |
| `DEFAULT_CREDITS` | 新用户默认积分 | 否 | `100` |

## Instance 实例配置

| 变量 | 说明 | 必填 | 默认值 |
|------|------|------|--------|
| `INSTANCE_TIMEOUT` | **目前不生效**：只做了环境变量校验，没有任何代码读取它。实例回收看 machine 侧的 `SESSION_ACTIVITY_TIMEOUT` / `DISCONNECTION_TIMEOUT`（见下） | 否 | `60000` |
| `MAX_SESSIONS_PER_USER` | 每用户最大同时活跃会话数 | 否 | `20` |
| `MAX_INSTANCES` | 最大并发实例数 | 否 | `10` |
| `PUBLIC_MACHINE_ENDPOINT` | 公网机器端点 | 否 | - |

### 会话超时与心跳对账（双向）

- **接入超时**：会话创建后超过 `SESSION_CONNECT_TIMEOUT_MS` 仍没有客户端接入，管理端会把它结算为 `expired`（按已占用时长计费）并释放并发槽；机器端的 `SESSION_TIMEOUT` 到点也会自行关闭这类浏览器。
- **心跳对账是双向的**（机器心跳携带 `active_session_ids`，旧版本机器端不带列表则整体跳过）：
  - 库里活跃、但机器上报列表里没有的会话：按断开结算。创建不足 3 分钟的会话有宽限，不会被误结算（浏览器可能还在启动）。
  - 机器上报列表里有、但管理端已不是活跃会话的浏览器（`error` / `expired` / `completed`，或库里已无此行）：视为幽灵浏览器，管理端通知机器关闭，每台机器每条心跳最多关 20 个。`disconnected`（保活期内可重连）的会话不会被管理端关闭。


## Machine 机器服务配置

| 变量 | 说明 | 必填 | 默认值 |
|------|------|------|--------|
| `MACHINE_ID` | 机器节点唯一标识 | 否 | 每次启动随机 uuid |
| `MACHINE_NAME` | 机器显示名称 | 否 | 主机名 |
| `MANAGER_HOST` | 管理服务器 gRPC 地址，格式 `host:port` | 否 | `localhost:50051` |
| `MACHINE_IP` | 机器对外的 IP 或域名（注册到管理端，客户端按它连接） | 否 | 自动探测第一块非回环 IPv4 网卡 |
| `MACHINE_GRPC_PORT` | 机器 gRPC 监听端口 | 否 | `50052` |
| `GRPC_AUTH_SECRET` | gRPC 共享密钥，与 manager 配同一个值（见 Server 配置） | 否 | - |
| `PROXY_PORT` | 机器 WebSocket 代理端口（manager 侧同名变量默认 `8081`） | 否 | `8082` |
| `MACHINE_HEALTH_PORT` / `MACHINE_HEALTH_HOST` | 健康检查 HTTP 端口 / 监听地址 | 否 | `9100` / `0.0.0.0` |
| `DATA_DIR` | 机器数据目录 | 否 | `<工作目录>/data` |
| `CHROME_PATH` | Chrome 可执行文件路径 | 否 | 按平台取默认路径 |
| `MAX_SESSIONS` | 本机最大会话数 | 否 | `10` |
| `SESSION_TIMEOUT` | 浏览器启动后等待客户端接入的超时（**毫秒**；必须是正数，0 仅管理端 `SESSION_CONNECT_TIMEOUT_MS` 支持）；到点仍无客户端接入就关闭浏览器并结算为 `expired`。和管理端的 `SESSION_CONNECT_TIMEOUT_MS` 配同一个值。旧版本不读取这个变量，升级后它开始生效，部署前核对现有的值 | 否 | `300000`（5 分钟） |
| `HEARTBEAT_INTERVAL` | 心跳间隔（毫秒） | 否 | `30000` |
| `DISCONNECTION_TIMEOUT` | 断连回收等待（毫秒） | 否 | `10000` |
| `ACTIVITY_REPORT_INTERVAL` | 活跃度上报间隔（毫秒） | 否 | `3000` |
| `SESSION_ACTIVITY_TIMEOUT` | 会话无活跃回收时间（毫秒） | 否 | `10000` |

> 会话什么时候被回收，实际由上面两个变量决定（manager 侧的 `SESSION_TIMEOUT` 和 `INSTANCE_TIMEOUT` 目前都没有代码读取）：已连接但超过 `SESSION_ACTIVITY_TIMEOUT` 没有任何活动 → 按断开处理；断开后超过 `DISCONNECTION_TIMEOUT` 没有重新接入 → 关闭浏览器。

> 旧文档在这里还列过 `MANAGEMENT_SERVER_URL`、`STATUS_REPORT_INTERVAL`、`MACHINE_PORT`、`MAX_INSTANCES`，代码里并不读取，已移除；上面的"必填"列以代码为准，这些机器变量都有默认值。

## Demo 体验配置

| 变量 | 说明 | 必填 | 默认值 |
|------|------|------|--------|
| `DEMO_ENABLED` | 是否开启 demo 体验，只认 `true` / `false`（只有 `false` 会关闭） | 否 | 开启 |
| `DEMO_MAX_SESSIONS` | 同时存在的 demo 会话上限（1..100000） | 否 | `20` |
| `DEMO_IDLE_TIMEOUT` | demo 会话空闲超时（**秒**，1..31536000；另有 30 分钟绝对超时） | 否 | `300` |

## 日志配置

| 变量 | 说明 | 必填 | 默认值 |
|------|------|------|--------|
| `LOG_LEVEL` | 日志级别：`fatal` / `error` / `warn` / `info` / `debug` / `trace` / `silent`（大小写不敏感） | 否 | `info` |

## Docker 部署配置

| 变量 | 说明 | 必填 | 默认值 |
|------|------|------|--------|
| `PUBLIC_IP` | 服务器的公网 IP | 是* | `127.0.0.1` |
| `MYSQL_ROOT_PASSWORD` | MySQL root 密码 | 如用 MySQL | - |

\* 如果机器服务需要对外暴露，必须设置正确的公网 IP。

## 校验规则

进程启动时用 Zod（`src/config/env.ts` 为 manager，`src/machine/config.ts` 为 machine）校验环境变量，不合法直接退出并在日志里打出 `变量名: 原因`：

- 端口（`PORT`、`GRPC_PORT`、`PROXY_PORT`、`DB_PORT`、`MACHINE_GRPC_PORT`、`MACHINE_HEALTH_PORT`）必须是 1..65535 的整数。
- 超时 / 间隔 / 数量（`INSTANCE_TIMEOUT`、`MACHINE_MONITOR_INTERVAL`、`SESSION_TIMEOUT`、`MAX_SESSIONS_PER_USER`、`DEMO_*`、machine 的各 `*_TIMEOUT` / `*_INTERVAL`）必须是正整数，不再接受 `abc`、`0`、负数、小数。
- 连接池 `DB_POOL_MIN` / `DB_POOL_MAX` 为非负整数，且 min ≤ max。
- `LOG_LEVEL`、`DB_TYPE`、`DB_DRIVER`、`NODE_ENV` 只接受枚举值。
- `JWT_SECRET` 在生产环境必填且至少 32 个字符。
- 变量写成空值（`PORT=`）按未设置处理，落到默认值。
- `GRPC_AUTH_SECRET` 可选：写成空值等于未设置（不启用 gRPC 鉴权）；设置了就必须非空，不足 16 个字符不阻止启动但会告警，生产环境未设置也会告警。

## 完整 `.env` 示例

```bash
# ============ Server ============
PORT=3000
HOST=0.0.0.0
NODE_ENV=production
GRPC_PORT=50051
# GRPC_AUTH_SECRET=   # 可选，openssl rand -base64 32 生成，与 machine 配同一个值

# ============ Database ============
DB_TYPE=sqlite
DB_PATH=./data/database.sqlite

# DB_TYPE=mysql
# DB_HOST=localhost
# DB_PORT=3306
# DB_USER=playwright
# DB_PASSWORD=your-password

# ============ Auth ============
JWT_SECRET=your-strong-secret-key-at-least-32-characters
JWT_EXPIRES_IN=1d
ADMIN_USERNAME=admin
ADMIN_PASSWORD=your-strong-password

# ============ Credits ============
CREDIT_RATE=1
DEFAULT_CREDITS=100

# ============ Instance ============
INSTANCE_TIMEOUT=60000
SESSION_TIMEOUT=60
PROXY_PORT=8081
SESSION_CONNECT_TIMEOUT_MS=300000

# ============ Logging / CORS ============
LOG_LEVEL=info
# CORS_ORIGINS=https://app.example.com,https://admin.example.com
# HTTPS=true
# webhook 消费者在内网时才打开（默认只允许发往公网地址）
# WEBHOOK_ALLOW_PRIVATE_NETWORKS=true

# ============ Demo ============
DEMO_ENABLED=true
DEMO_MAX_SESSIONS=20
DEMO_IDLE_TIMEOUT=300
```

## 完整机器 `.env` 示例

```bash
# ============ Machine ============
NODE_ENV=production
MACHINE_ID=machine-1
MACHINE_NAME=machine-1
MANAGER_HOST=your-server:50051
MACHINE_IP=your-machine-public-ip
MACHINE_GRPC_PORT=50052
PROXY_PORT=8082
MACHINE_HEALTH_PORT=9100
DATA_DIR=/app/data
CHROME_PATH=/usr/bin/google-chrome-stable
MAX_SESSIONS=10
SESSION_TIMEOUT=300000
HEARTBEAT_INTERVAL=30000
DISCONNECTION_TIMEOUT=10000
ACTIVITY_REPORT_INTERVAL=3000
SESSION_ACTIVITY_TIMEOUT=10000
```
