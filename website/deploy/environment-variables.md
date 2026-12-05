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
| `SESSION_TIMEOUT` | **目前不生效**：manager 侧只解析并写进配置（秒），没有任何代码读取它。注意它和 machine 侧的同名变量（毫秒，等待客户端接入的超时）不是一回事 | 否 | `60` |
| `SESSION_CONNECT_TIMEOUT_MS` | 会话创建后等待客户端接入的超时（**毫秒**），超时仍未接入则结算为 `expired` 并释放并发槽；`0` 表示关闭。超时结算时按已占用时长计费，想减少用户损失就调小这个值 | 否 | `300000`（5 分钟） |
| `CORS_ORIGINS` | 允许的 CORS 来源，逗号分隔，空项忽略。未设置时：生产环境不放行任何来源，其它环境为 `http://localhost:3000`、`http://localhost:5173` | 否 | - |
| `HTTPS` | 是否启用 HSTS，只认 `true` / `false`，且只在 `NODE_ENV=production` 时生效 | 否 | `false` |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | 是否允许 webhook 发往内网 / 回环 / 链路本地 / 云元数据地址，只认 `true` / `false`。默认拦截（防 SSRF）；只有 webhook 消费者部署在内网时才设为 `true` | 否 | `false` |
| `WEBHOOK_DELIVERY_INTERVAL_MS` | webhook 投递轮询间隔（**毫秒**）。manager 按这个间隔把 `webhook_events` 里未投递的事件 POST 到用户的 `webhook_url`；`0` 表示关闭投递器（事件只入库，不发送） | 否 | `5000`（5 秒） |
| `WEBHOOK_MAX_DELIVERY_ATTEMPTS` | 单个 webhook 事件最多尝试多少次（≥1 的整数）。失败后按 `30s` / `2min` / `10min` / `1h` 的间隔退避重试（第 1 次失败等 30 秒，第 2 次等 2 分钟……超过 4 次一律 1 小时）；达到上限后不再重试，事件保持未投递并记录最后一次错误 | 否 | `5` |
| `WEBHOOK_MAX_EVENT_AGE_MS` | 只投递「创建时间不超过这个时长」的事件（**毫秒**）。进程重启后，这个窗口内没发出去的事件会补发；更早的历史积压**既不会补发，也不会被标记或改写**（保持未投递留在表里，便于人工核对）。`0` 表示不限年龄、补发所有积压（升级后首次启动请慎重使用） | 否 | `3600000`（1 小时） |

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
| `INSTANCE_TIMEOUT` | **目前不生效**：只做了环境变量校验，没有任何代码读取它。会话回收看 machine 侧的 `SESSION_TIMEOUT`（从未接入）和 `DISCONNECTION_TIMEOUT`（断开后），见下 | 否 | `60000` |
| `MAX_SESSIONS_PER_USER` | 每用户最大同时活跃会话数 | 否 | `20` |
| `MAX_INSTANCES` | 最大并发实例数 | 否 | `10` |
| `PUBLIC_MACHINE_ENDPOINT` | 公网机器端点 | 否 | - |
| `MACHINE_CPU_OVERLOAD_THRESHOLD` | 分配会话时的机器 CPU 过载阈值（%），超过的机器会被优先避开 | 否 | `85` |
| `MACHINE_MEMORY_OVERLOAD_THRESHOLD` | 分配会话时的机器内存压力过载阈值（%），超过的机器会被优先避开 | 否 | `90` |
| `MACHINE_BREAKER_FAILURE_THRESHOLD` | 同一台机器连续启动浏览器失败多少次后熔断（暂停分配），`0` 表示不熔断 | 否 | `1` |
| `MACHINE_BREAKER_COOLDOWN_MS` | 首次熔断的冷却时长（毫秒），冷却期内再失败则翻倍 | 否 | `60000` |
| `MACHINE_BREAKER_MAX_COOLDOWN_MS` | 熔断冷却时长上限（毫秒） | 否 | `600000` |

### 会话超时与心跳对账（双向）

- **接入超时**：会话创建后超过 `SESSION_CONNECT_TIMEOUT_MS` 仍没有客户端接入，管理端会把它结算为 `expired`（按已占用时长计费）并释放并发槽；机器端的 `SESSION_TIMEOUT` 到点也会自行关闭这类浏览器。
- **心跳对账是双向的**（机器心跳携带 `active_session_ids`，旧版本机器端不带列表则整体跳过）：
  - 库里活跃、但机器上报列表里没有的会话：按断开结算。创建不足 3 分钟的会话有宽限，不会被误结算（浏览器可能还在启动）。
  - 机器上报列表里有、但管理端已不是活跃会话的浏览器（`error` / `expired` / `completed`，或库里已无此行）：视为幽灵浏览器，管理端通知机器关闭，每台机器每条心跳最多关 20 个。`disconnected`（保活期内可重连）的会话不会被管理端关闭。


### 机器负载与内存压力口径

- 分配会话时，管理端在"实例数未满"的机器里优先选 CPU 和内存压力都没超过阈值的（仍按实例数从少到多）；所有机器都超阈值时照常分配，不会拒绝服务。机器指标超过 90 秒没有更新时视为未知，不参与过载判定；指标是否新鲜看**管理端收到心跳的时刻**，不看数据库里的 `last_seen`。
- **实例数（`instance_count`）每条心跳校正**：以前心跳直接用机器上报的活跃浏览器数覆盖，会把"刚创建、浏览器还在启动"的会话预留抹掉（库里已是 `created`、机器列表里还没有），容量判断 `instance_count < max_instances` 被超发。现在每条心跳管理端按 **max(库内 `created` / `connected` 会话数, 机器上报的存活浏览器数)** 校正：偏大时只在"读到的旧值没被别人改过"的情况下才写小（比较并交换），偏小时只升不降；期间有会话创建 / 结算改过就留给下条心跳。校正始终开启，没有开关。
- 机器上报的内存压力 = **max(内存使用率, swap 使用率)**。内存使用率按**可用内存**计算：Linux 用 `MemAvailable / MemTotal`，macOS 用 `vm_stat` 的 free + inactive + speculative 页；swap 使用率 = 已用 swap / 总 swap。没有 swap 时只看内存使用率。和旧口径 `(total - free) × 100%` 相比，新口径把可回收的缓存算作可用，通常数值更低；但只要 swap 开始被占用就会抬升。
- **容器内读 cgroup，读不到回退宿主机**：同一台宿主机上的多个容器用 `os.cpus()` / `/proc/meminfo` 读到的都是宿主机全局的数，区分不出谁出事。所以机器端在 Linux 上优先读自己的 cgroup v2 用量——CPU 用 `cpu.stat` 两次采样的差值，按 `cpu.max` 的配额（`quota / period`，没有配额时用宿主机核数）换算成百分比；内存用 `(memory.current − inactive_file) / memory.max`。**上报的 CPU = max(容器自身 CPU%, 宿主机全局 CPU%)**（前者说明自己的会话把它压满，后者说明被同机其它负载饿死）。不是 cgroup v2、或文件读不到（裸机、macOS、Windows、`memory.max` 为 `max`）时，行为和以前完全一致。
- **按启动结果熔断**：机器端启动浏览器失败（30 秒内没等到 DevTools 端点、gRPC 超时 / 不可用、Chrome 启动失败等）会被管理端记一笔；同一台机器连续失败达到 `MACHINE_BREAKER_FAILURE_THRESHOLD` 次就进入冷却，冷却期内不再给它分配新会话（先剔除它再做负载过滤；**所有有容量的机器都在冷却中则直接拒绝本次创建**：接口回 503 并提示可重试时间，不回退到冷却中的机器——否则单机部署时每个请求都还会去那台机器上等一次启动超时）。冷却期满自动恢复；冷却期内再失败，冷却时间翻倍（上限 `MACHINE_BREAKER_MAX_COOLDOWN_MS`）；启动成功一次即清零。会话级错误（已有共享数据会话、达到并发上限等）不算机器故障，不计数。`/health` 的 `components.grpc.circuitBreaker` 里能看到正在冷却的机器。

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
| `SESSION_ACTIVITY_TIMEOUT` | 名义上是「会话无活跃回收时间」（毫秒），**实际上不会回收已连接的会话**：客户端连着的时候，机器端的 WebSocket 代理每秒都会刷新活跃时间，客户端什么都不做也不会超时。它只在「活跃时间不再被刷新、但断开事件又没触发」的异常情况下兜底。客户端断开后的回收只由 `DISCONNECTION_TIMEOUT` 决定，调这个值没有效果 | 否 | `10000` |

> 会话什么时候被回收（manager 侧的 `SESSION_TIMEOUT` 和 `INSTANCE_TIMEOUT` 目前都没有代码读取）：
>
> - 创建后一直没有客户端接入：机器端到 `SESSION_TIMEOUT` 关闭浏览器，管理端到 `SESSION_CONNECT_TIMEOUT_MS` 把会话结算为 `expired`。
> - 客户端断开后超过 `DISCONNECTION_TIMEOUT` 没有重新接入 → 关闭浏览器。已连接的会话**不会**因为「不活跃」被回收（见上面 `SESSION_ACTIVITY_TIMEOUT` 的说明）。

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
MACHINE_CPU_OVERLOAD_THRESHOLD=85
MACHINE_MEMORY_OVERLOAD_THRESHOLD=90
MACHINE_BREAKER_FAILURE_THRESHOLD=1
MACHINE_BREAKER_COOLDOWN_MS=60000
MACHINE_BREAKER_MAX_COOLDOWN_MS=600000

# ============ Logging / CORS ============
LOG_LEVEL=info
# CORS_ORIGINS=https://app.example.com,https://admin.example.com
# HTTPS=true
# webhook 消费者在内网时才打开（默认只允许发往公网地址）
# WEBHOOK_ALLOW_PRIVATE_NETWORKS=true
# webhook 投递：轮询间隔 / 单事件最多尝试次数 / 只补发多久以内创建的事件（都是毫秒）；间隔设 0 = 只入库不发送
# WEBHOOK_DELIVERY_INTERVAL_MS=5000
# WEBHOOK_MAX_DELIVERY_ATTEMPTS=5
# WEBHOOK_MAX_EVENT_AGE_MS=3600000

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
