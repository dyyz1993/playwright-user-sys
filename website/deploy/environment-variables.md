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
| `SCREENSHOT_WAIT_TIMEOUT_MS` | 截图接口（`GET /api/sessions/:id/screenshot`）等**本地**会话新图的上限（**毫秒**，1000~60000 的整数；非法值回落默认并 warn 一次）。到点还没等到机器回报就照旧返回会话现有的图 | 否 | `8000` |
| `REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS` | 截图接口等**云端**会话新图的上限（**毫秒**，取值范围同上）：云端网关到厂商的下行链路慢，实测 12~23 秒才存下新图，所以云端单独一档 | 否 | `20000` |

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
| `DISCONNECTION_TIMEOUT` | 客户端断开后的保活期（**毫秒**），和 machine 侧同名变量、**配同一个值（不要比 machine 侧短）**。管理端只在判断「`disconnected` 的会话重连时是否已经过了保活期」时读它（issue #108）：过了就不再转发，直接回 `410`。不配的话管理端一律把重连转发给 machine 去判 | 否 | 未设置（一律转发） |
| `INSTANCE_TIMEOUT` | **目前不生效**：只做了环境变量校验，没有任何代码读取它。会话回收看 machine 侧的 `SESSION_TIMEOUT`（从未接入）和 `DISCONNECTION_TIMEOUT`（断开后），见下 | 否 | `60000` |
| `MAX_SESSIONS_PER_USER` | 每用户最大同时活跃会话数 | 否 | `20` |
| `MAX_INSTANCES` | 最大并发实例数 | 否 | `10` |
| `PUBLIC_MACHINE_ENDPOINT` | 公网机器端点 | 否 | - |
| `MACHINE_CPU_OVERLOAD_THRESHOLD` | 分配会话时的机器 CPU 过载阈值（%），超过的机器会被优先避开；**所有**有容量的机器都超过时拒绝本次创建（见下「按负载拒绝」）。CPU 读数是**机器自己的**（口径见 machine 侧的 `MACHINE_CPU_USAGE_BASIS`），宿主机全局 CPU 不参与过载判定，只在实例数相同的机器之间优先选宿主机更空闲的那台 | 否 | `85` |
| `MACHINE_MEMORY_OVERLOAD_THRESHOLD` | 分配会话时的机器内存压力过载阈值（%），超过的机器会被优先避开；全部超过时同样拒绝。压力口径见下（= max(内存使用率, swap 使用率)） | 否 | `90` |
| `MACHINE_REJECT_WHEN_OVERLOADED` | 所有有容量的机器都超过 CPU / 内存阈值时：`true` 拒绝新会话（接口回 503 并带 `Retry-After`）；`false` 回退为按实例数分配（2026-12 之前的旧行为）。只认 `true` / `false` | 否 | `true` |
| `MACHINE_RECLAIM_IDLE_UNDER_PRESSURE` | 资源紧张时提前回收空闲会话：并发槽全满时先回收 1 个空闲会话再放行；机器连续 2 条心跳过载后，每条心跳回收 1 个。只回收客户端连续 `SESSION_IDLE_RECLAIM_MIN_MS` 没有发来任何数据消息的会话，空闲最久的先来；正在使用的会话不会被回收。`false` 完全不做。只认 `true` / `false` | 否 | `true` |
| `SESSION_IDLE_RECLAIM_MIN_MS` | 提前回收要求的空闲时长（**毫秒**）：客户端连续这么久没有任何数据消息的会话才算候选。machine 侧的同名变量是下限，实际取两者较大值 | 否 | `300000`（5 分钟） |
| `MACHINE_BREAKER_FAILURE_THRESHOLD` | 同一台机器连续启动浏览器失败多少次后熔断（暂停分配），`0` 表示不熔断 | 否 | `1` |
| `MACHINE_BREAKER_COOLDOWN_MS` | 首次熔断的冷却时长（毫秒），冷却期内再失败则翻倍 | 否 | `60000` |
| `MACHINE_BREAKER_MAX_COOLDOWN_MS` | 熔断冷却时长上限（毫秒） | 否 | `600000` |

### 会话超时与心跳对账（双向）

- **接入超时**：会话创建后超过 `SESSION_CONNECT_TIMEOUT_MS` 仍没有客户端接入，管理端会把它结算为 `expired`（按已占用时长计费）并释放并发槽；机器端的 `SESSION_TIMEOUT` 到点也会自行关闭这类浏览器。
- **心跳对账是双向的**（机器心跳携带 `active_session_ids`，旧版本机器端不带列表则整体跳过）：
  - 库里活跃、但机器上报列表里没有的会话：按断开结算。创建不足 3 分钟的会话有宽限，不会被误结算（浏览器可能还在启动）。
  - 机器上报列表里有、但管理端已不是活跃会话的浏览器（`error` / `expired` / `completed`，或库里已无此行）：视为幽灵浏览器，管理端通知机器关闭，每台机器每条心跳最多关 20 个。`disconnected`（保活期内可重连）的会话不会被管理端关闭。


### 机器负载与内存压力口径

- 分配会话时，管理端在"实例数未满"的机器里优先选 CPU 和内存压力都没超过阈值的（仍按实例数从少到多）。机器指标超过 90 秒没有更新时视为未知，不参与过载判定；指标是否新鲜看**管理端收到心跳的时刻**，不看数据库里的 `last_seen`。
- **按负载拒绝**：所有有容量的机器都超过阈值时，默认拒绝本次创建（REST 回 503 并带 `Retry-After: 30`；CDP 的 `/json/version`、`/json/new`、apiKey WebSocket 直连同样回 503），不再回退到过载的机器上。以前这里是"照常分配、不拒绝服务"，但把新会话压到已经过载的机器上只会拖慢它上面的所有会话、更容易启动超时。阈值还没校准好时把 `MACHINE_REJECT_WHEN_OVERLOADED` 设为 `false` 即可恢复旧行为。并发槽全部已满时同样回 503（以前是 500），并在之前先尝试回收 1 个空闲会话腾位置。
- **资源紧张时提前回收空闲会话**：两种触发：并发槽全满且有新会话在等（先回收 1 个再放行，回收不到才回 503）；机器连续 2 条心跳过载（之后每条心跳回收 1 个，直到不再过载）。「空闲」指客户端连续 `SESSION_IDLE_RECLAIM_MIN_MS` 没有发来任何数据消息（活动口径见 machine 侧的 `SESSION_ACTIVITY_TIMEOUT`），多个候选时空闲最久的先回收，执行前会再核对一次，正在使用的会话任何时候都不会被回收。被回收的会话结算为 `expired`，`session.expired` webhook 带 `reason: resource_pressure`。旧版本机器端没有这个接口，按"一个都没回收"处理。`MACHINE_RECLAIM_IDLE_UNDER_PRESSURE=false` 关闭。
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
| `MACHINE_HEALTH_PORT` / `MACHINE_HEALTH_HOST` | 健康检查 HTTP 端口 / 监听地址（端口注册时上报给管理端，管理端取截图按它回源；旧机器端没上报时管理端按 `9100` 处理） | 否 | `9100` / `0.0.0.0` |
| `DATA_DIR` | 机器数据目录。管这些：storageState 等临时目录（`<DATA_DIR>/temp`，也是上传文件的落盘目录）、浏览器 pid 登记表（`<DATA_DIR>/run/browser-pids`）、截图目录（`<DATA_DIR>/screenshots`）。**不管浏览器 profile**（归 `USER_DATA_DIR`），也不管日志目录（固定是 `<工作目录>/logs`）。Docker 部署里工作目录和卷是同一个地方，不用配 | 否 | `<工作目录>/data` |
| `USER_DATA_DIR` | 浏览器 profile 根目录（共享 / 独立会话的 cookie、登录态都在这）。必须是**绝对路径**，不能是 `/` 或用户主目录，否则启动即报错退出。不配时是 `<工作目录>/data/user-data`，和旧版本完全一致。**裸机按版本分目录部署**（`WorkingDirectory` 指向版本目录）时必须配它，或者在每个版本目录里放软链 `data -> <数据目录>`，否则每换一次版本目录，共享 profile 就变成一份全新的。启动日志里的「机器端数据目录」一行会列出实际路径 | 否 | `<工作目录>/data/user-data` |
| `MACHINE_CPU_USAGE_BASIS` | 心跳里 CPU 使用率的口径，管理端据此判断这台机器过不过载（跳过 / 拒绝新会话 / 持续过载时回收空闲会话）。`own`（默认）：只看机器自己的 CPU，容器里是 cgroup 自己的 CPU%，裸机就是整机 CPU；`host`：只用宿主机全局 CPU；`max`：`max(机器自己的, 宿主机全局)`，2026-12 之前的旧行为。**机器容器和别的负载共用宿主机时用默认的 `own`**，否则宿主机上别人的负载会让这台机器明明空闲（2~3 个会话 / 上限 10）也被判过载。`own` 下宿主机全局 CPU 仍会单独上报，管理端只用来在实例数相同的机器之间优先选宿主机更空闲的那台。只认这三个值。Docker 部署由 compose 的 machine 段从 `.env` 传入（模板已带这一行，`.env` 里配了就生效） | 否 | `own` |
| `CHROME_PATH` | Chrome 可执行文件路径 | 否 | 按平台取默认路径 |
| `MAX_SESSIONS` | 本机最大会话数 | 否 | `10` |
| `SESSION_TIMEOUT` | 浏览器启动后等待客户端接入的超时（**毫秒**；必须是正数，0 仅管理端 `SESSION_CONNECT_TIMEOUT_MS` 支持）；到点仍无客户端接入就关闭浏览器并结算为 `expired`。和管理端的 `SESSION_CONNECT_TIMEOUT_MS` 配同一个值。旧版本不读取这个变量，升级后它开始生效，部署前核对现有的值 | 否 | `300000`（5 分钟） |
| `HEARTBEAT_INTERVAL` | 心跳间隔（毫秒） | 否 | `30000` |
| `DISCONNECTION_TIMEOUT` | 客户端断开后等待重连的时间（毫秒）：这段时间里客户端可以用同一个 `sessionId` 重新接入，超时没有重连就关闭浏览器并结算。代码默认 10 秒，compose 默认配成 10 分钟 | 否 | `10000` |
| `ACTIVITY_REPORT_INTERVAL` | 空闲巡检间隔（毫秒）：每隔这么久检查一遍已连接的会话有没有到 `SESSION_ACTIVITY_TIMEOUT` | 否 | `3000` |
| `SESSION_ACTIVITY_TIMEOUT` | 已连接会话的空闲回收时间（**毫秒**）：客户端连续这么久**没有发来任何数据消息**（CDP 数据帧、`/events` 输入事件），机器端就关闭浏览器，会话结算为 `expired` 并发 `session.expired`（`reason: idle_timeout`）。WebSocket 的 ping / pong 不算活动，浏览器推给客户端的数据（推流、已订阅的事件）也不算；一有消息重新计时。`0` 表示关闭空闲回收（提前回收也一并关闭）。**2026-12 之前这个变量不生效**（CDP 代理每秒无条件刷新活动时间），升级后开始生效，部署前核对现有的值 | 否 | `1800000`（30 分钟） |
| `SESSION_IDLE_RECLAIM_MIN_MS` | 提前回收（资源紧张时由管理端发起）要求的最小空闲时长（**毫秒**）。管理端传来的阈值只能比它长：gRPC 端口没配密钥时没有鉴权，这个下限保证刚停顿几秒的会话不会被回收。想调低提前回收的门槛时，管理端和机器端要一起改 | 否 | `300000`（5 分钟） |
| `REMOTE_BROWSERS_CONFIG` | 远程浏览器后端的配置文件路径（JSON）。设了之后这台机器就是「云端网关」：经 CDP 去连第三方的云浏览器，不在本机启动浏览器。**不设或文件不存在 = 功能关闭**，机器端行为和以前一样。配置写错（JSON 解析失败、重名、不认识的 `kind`、缺必填字段）时启动失败并打出具体是哪一项。配置文件怎么写、各家厂商要哪些字段见 [部署指南 · 云端浏览器](../../DEPLOY.md#云端浏览器兜底容量) | 否 | 不设 |
| `REMOTE_KEEPALIVE_PING_MS` | 云端会话的保活间隔（毫秒）：网关自己每隔这么久 ping 一次到厂商的 CDP 连接，兜住厂商的空闲回收；ping 失败说明这条连接已经不在了，会话按 `remote_disconnected` 结束。只在配置了 `REMOTE_BROWSERS_CONFIG` 时生效 | 否 | `45000` |
| `REMOTE_SCREENSHOT_QUALITY` | 云端会话截图的 WebP 质量（1~100 整数）：网关到厂商的下行链路慢，云端会话的截图存成 WebP（尺寸不变，字节约为 jpeg80 的一半），本地会话仍是 jpeg 80 不受它影响 | 否 | `50` |

> 会话什么时候被回收（manager 侧的 `SESSION_TIMEOUT` 和 `INSTANCE_TIMEOUT` 目前都没有代码读取）：
>
> - 创建后一直没有客户端接入：机器端到 `SESSION_TIMEOUT` 关闭浏览器，管理端到 `SESSION_CONNECT_TIMEOUT_MS` 把会话结算为 `expired`。
> - 客户端断开后超过 `DISCONNECTION_TIMEOUT` 没有重新接入 → 关闭浏览器。
>
> - **已连接但客户端连续 `SESSION_ACTIVITY_TIMEOUT` 没有发来任何数据消息** → 关闭浏览器，结算为 `expired`（`session.expired` 带 `reason: idle_timeout`）。只发 WebSocket ping 不算在用。
>
> - 资源紧张时（并发槽全满且有新会话在等，或机器持续过载），空闲超过 `SESSION_IDLE_RECLAIM_MIN_MS` 的会话可能被**提前回收**，空闲最久的先来（`reason: resource_pressure`）；这段时间里有消息的会话不会被回收。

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
- 超时 / 间隔 / 数量（`INSTANCE_TIMEOUT`、`MACHINE_MONITOR_INTERVAL`、`SESSION_TIMEOUT`、`MAX_SESSIONS_PER_USER`、`DEMO_*`、machine 的各 `*_TIMEOUT` / `*_INTERVAL`）必须是正整数，不再接受 `abc`、`0`、负数、小数（例外：machine 的 `SESSION_ACTIVITY_TIMEOUT` 和管理端的 `SESSION_CONNECT_TIMEOUT_MS` 接受 `0`，表示关闭对应的回收）。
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
# 所有有容量的机器都过载时拒绝新会话（false = 回退为按实例数分配）
MACHINE_REJECT_WHEN_OVERLOADED=true
# 资源紧张时提前回收空闲会话（false = 不做）
MACHINE_RECLAIM_IDLE_UNDER_PRESSURE=true
# 提前回收要求的空闲时长（毫秒），和 machine 侧配同一个值
SESSION_IDLE_RECLAIM_MIN_MS=300000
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
# DATA_DIR=/app/data
CHROME_PATH=/usr/bin/google-chrome-stable
MAX_SESSIONS=10
SESSION_TIMEOUT=300000
HEARTBEAT_INTERVAL=30000
DISCONNECTION_TIMEOUT=10000
ACTIVITY_REPORT_INTERVAL=3000
# 工作目录和版本目录不在一起时必填：浏览器 profile 根目录（绝对路径）
# USER_DATA_DIR=/var/lib/playwright-user-sys/user-data
# 心跳里 CPU 使用率的口径：own（默认，只看机器自己的 CPU）/ host（只用宿主机全局）/ max（两者取大，旧行为）
# MACHINE_CPU_USAGE_BASIS=own
# 已连接会话的空闲回收时间（毫秒），0 = 关闭
SESSION_ACTIVITY_TIMEOUT=1800000
# 提前回收的最小空闲时长（毫秒），是管理端那个值的下限
SESSION_IDLE_RECLAIM_MIN_MS=300000
```
