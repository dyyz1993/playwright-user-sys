# 更新日志

## Unreleased

### feat: 空闲会话会被回收（#99）

- **已连接但一直不发消息的会话，以前永远不会被回收**：客户端只要保持连接，哪怕一个指令都不发，浏览器就一直开着占内存。现在客户端连续 `SESSION_ACTIVITY_TIMEOUT` 没有发来任何数据消息，机器端就关闭浏览器，会话结算为 `expired`，发 `session.expired` webhook（带 `reason: idle_timeout`）
- **什么算在用**：客户端发往浏览器的 CDP 数据消息，以及 `/events` 通道的输入事件。WebSocket 的 ping / pong **不算**——只维持心跳、不发指令的连接同样会被回收；浏览器推给客户端的数据（截图推流、已订阅的事件）也不算。一有消息就重新计时
- **`SESSION_ACTIVITY_TIMEOUT` 从这一版开始才真正生效**：这个变量和文档一直都在，但 CDP 代理每秒无条件刷新活跃时间，以前配多大都不会触发。现在默认 30 分钟，`0` 表示关闭。**升级前核对已有的值**——以前它不起作用，升级后立即生效，只收推流、长时间不发指令的客户端会被回收

### feat: 资源紧张时拒绝新会话、提前回收空闲会话（#100）

- **以前每台机器都超过 CPU / 内存阈值时，新会话照样被分配到过载的机器上**：「优先避开过载机器」在全部过载时等于没有。现在默认拒绝本次创建，`POST /api/sessions` 回 `503` 并带 `Retry-After: 30`；CDP 入口（`/json/version`、`/json/new`）和 WebSocket 直连的握手请求同样回 503。把 `MACHINE_REJECT_WHEN_OVERLOADED` 设为 `false` 恢复以前的「照常分配」
- **所有机器并发槽已满时也回 503**（以前是 500），同样带 `Retry-After`；文案区分「并发已满」和「当前没有在线的机器」
- **SDK 抛出的请求错误带上了状态码**：以前只有一个 `Error` 和文案，分不清是「稍后重试」还是请求写错了。现在错误上有 `status`，503 时还有 `retryAfterSeconds`（取自 `Retry-After`），用 `isApiRequestError` 收窄类型
- **资源紧张时提前回收空闲会话**（`MACHINE_RECLAIM_IDLE_UNDER_PRESSURE`，默认开）：并发槽全满且有新会话在等时，先回收 1 个空闲会话再放行，回收不到才回 503；机器连续 2 条心跳过载后，每条心跳回收 1 个
- **只回收没在用的，空闲最久的先来**：候选是客户端连续 `SESSION_IDLE_RECLAIM_MIN_MS`（默认 5 分钟）没有发来任何数据消息的会话，执行前会再核对一次，正在使用的会话任何时候都不会被回收。被回收的会话结算为 `expired`，webhook 带 `reason: resource_pressure`
- **新旧版本可以混跑**：旧版本 machine 没有回收接口，新 manager 对它按「一个都没回收」处理，只是腾不出位置；新 machine 回收后上报的状态旧 manager 也认。两端都升级后才有完整效果

### fix: WebSocket 直连的会话不再因为 60 秒没发消息被关掉（#101）

- **带着 apiKey 直接连 WebSocket（不先建会话，连上时自动创建）的客户端，只要 60 秒内没发数据，浏览器就被关掉、会话被结算**：管理端代理把这个「心跳超时」当成了会话结束。其实它只说明客户端有一阵子没发数据，socket 并没有关（客户端可能只是连着看推流）。现在这条路径和带 `sessionId` 的路径一样，只释放连接计数，会话保留，是否回收交给统一的空闲回收（见上）

### feat: gRPC 鉴权

- **gRPC 端口可以加共享密钥了**：manager 和 machine 的 gRPC 端口以前完全没有鉴权，能连上端口的人带着 `machine_id` 就能起浏览器、绕过计费。现在设置环境变量 `GRPC_AUTH_SECRET` 后，两端都要求调用方在 gRPC 元数据 `x-grpc-auth` 里带同一个值，缺失或不符返回 `UNAUTHENTICATED`
- **默认不开启**：不配或留空时行为和以前完全一样（生产环境下未配置会在启动日志里告警）。建议用 `openssl rand -base64 32` 生成
- **两端必须配同一个值**：manager 和所有 machine 都要配，客户端会在每次调用里自动带上
- **升级顺序**：先给所有 machine 配好密钥（未开启鉴权的 manager 接受带密钥的调用），再给 manager 配。反过来 manager 先开启后，没带密钥的旧 machine 注册、心跳都会被拒绝，直到它也配上密钥

### fix: webhook 事件现在会真正发出去（#89）

- **以前配置了 `webhook_url` 也没用**：事件只会写进 `webhook_events`（`delivered=0, attempts=0`），从来没有代码把它 POST 出去。现在 manager 定时投递未发送的事件（默认每 5 秒一轮，同一用户的事件按创建顺序逐条发）
- **失败会重试**：按 `30s` / `2min` / `10min` / `1h` 的间隔退避，默认最多 5 次；达到上限后不再重试，事件保持未投递，最后一次错误能在事件记录里看到。用户不存在或没有配置 `webhook_url` 的事件直接放弃，不发请求
- **历史积压默认不补发**：只投递创建不超过 1 小时的事件，进程重启后最近一小时没发出去的会补发；更早的积压既不补发也不会被标记或改写。确实需要补发时把 `WEBHOOK_MAX_EVENT_AGE_MS` 设为 `0`（慎重：会把所有积压一次性发给用户）
- **环境变量**（manager）：`WEBHOOK_DELIVERY_INTERVAL_MS`（轮询间隔，`0` 关闭投递器，默认 `5000`）、`WEBHOOK_MAX_DELIVERY_ATTEMPTS`（最多尝试次数，默认 `5`）、`WEBHOOK_MAX_EVENT_AGE_MS`（事件年龄上限，默认 `3600000`）
- 手动调用 `processPendingWebhooks()` 的行为跟着变了：上限从写死的 3 次改为 `WEBHOOK_MAX_DELIVERY_ATTEMPTS`，并遵守年龄上限和退避

### fix: 计费

- **主机时区不是 UTC 时，刚创建的会话可能被按 8 小时扣点**：会话行刚插入、浏览器还没启动完的大约 2 秒里，`start_time` 是列默认值留下的时间文本，点数监控按进程时区去解析它（在 +08:00 的主机上差 8 小时，也就是 480 点）。监控正好落在这 2 秒里就会发生，启动失败的路径上多扣的点数不会退回。现在插入时显式写入开始时间，监控按数据库时区解析时间文本。进程时区是 UTC 的部署（容器默认）不受影响

### fix: 管理端 WebSocket 代理

- **经管理端代理（`/ws/connect`）接入的客户端，连满 5 分钟左右会被强制断开、浏览器被关掉**：代理每分钟清理一次「进入活跃集合超过 5 分钟」的连接，而它依据的时间戳只在连接建立时写过一次、从不刷新，量的是连接时长而不是是否失活；一直在收发数据的客户端恰好不会被 60 秒心跳释放，所以必定活不过 6 分钟。已去掉按年龄清理，连接是否失活只由每个连接自己的心跳判断。直连机器端的客户端不走这条路径，不受影响

### fix: 机器端被强杀后遗留的浏览器（#93）

- **以前机器端进程被 `kill -9` / OOM 杀掉后，它启动的 Chrome 会一直留着**（被过继给系统进程，每个约 100 MB），新起的机器端不认识它们，没有任何一方会再去关。现在浏览器启动成功时会登记它的 pid，机器端下次启动时核对后结束这些遗留进程
- **只结束能确认是自己的浏览器**：所属的机器端进程已经不在、登记的用户数据目录在本实例的数据根目录内、且进程命令行里就是这个目录，三条都满足才结束；同一数据目录还有别的机器端实例在运行时一律不动。任何时候都不会按进程名批量结束
- **升级前就已经遗留的浏览器不在清理范围内**（它们没有登记），需要手动处理一次

### fix: 同一条会话只关闭一次（#90）

- 显式关闭、浏览器断开事件、断连定时器几乎同时到达时，以前机器端会把 `closed` 上报两次。现在关闭进行中时，后到的关闭请求复用同一次关闭
- **`SESSION_ACTIVITY_TIMEOUT` 实际上不会回收已连接的会话**（当时只更正了文档）：客户端连着时机器端每秒都会刷新活跃时间，这个值调大调小都没有效果。空闲回收已在 #99 补上，见上面「空闲会话会被回收」
- 管理端 WebSocket 代理在心跳超时时的日志改成了实际情况：只是释放连接计数，socket 并没有关

### fix: 实时截图 / 删除机器

- **实时截图接口恢复工作**：`GET /api/sessions/:id/screenshot` 会先让 machine 现截一张图再返回。之前这条"截图请求"没有写进 gRPC 的 proto，发到 machine 时被丢成一条空消息，接口里等待截图的 3 秒一直是白等的（返回的还是旧截图）。现在 machine 会真的截图并回报
- **删除在线机器的实际行为**：只断开连接并删除数据库记录，**不会**停止 machine 进程，它上面的浏览器会话也不受影响；machine 进程之后会重新注册。代码里原本有一条"永久关闭"命令，但它同样不在 proto 里、从未送达，这次没有补上（补上会改变这个管理员接口的行为，需要单独决定）

### fix: 会话创建接口

- **严格模式真正生效**：`POST /api/sessions` 传了不认识的顶层字段现在返回 400 并点名字段。之前 Fastify 默认的 Ajv 配置会先把未知字段删掉再放行，Zod 的 `.strict()` 根本看不到它们（#66）。接口不支持 `url`（打开网址请在连上浏览器后自己导航），带着它以前被静默忽略、现在返回 400
- **REST 新增 `proxyBypass`**：按站点代理分流（`--proxy-bypass-list`），之前只有 WebSocket 入口支持（#66）
- **REST 新增 `timezone`**：之前 REST 入口并不接受这个字段，文档里写了但实际被悄悄丢掉；现在作用于整个会话（主页 + 新开的页面）（#64）
- **REST 新增 `browserArgs`**：给 Chromium 追加启动参数（`--site-per-process`、`--isolate-origins=...` 等），默认拒绝、只放行白名单（#65）。顶层 `args` 是它的别名：严格模式之前就有调用方在发 `args`（一直被静默丢弃），不收下它的话这些调用方会从"参数没生效"变成直接 400；两个同时传返回 400
- **`--enable-features` / `--disable-features` 取值的校验正则不再指数回溯**：`Feature:a,b.c` 这类不合法的值会让校验卡住事件循环（一个 200 字符的参数就够），任何登录用户都能触发；已收紧规则（`:参数` 一段里不再允许分隔符）。CodeQL 检出

### fix: 安全

- **移除 `userDataDir`**：之前调用方可以指定任意路径作为用户数据目录，而关闭会话时服务端会对该目录做递归删除，等于开放任意目录删除；也能把 profile 指到别的用户的共享目录。现在目录只由服务端按用户和会话推导
- **machine 的 gRPC 入口加了校验**：gRPC 端口本身没有鉴权，`session_id` 格式、启动参数白名单、`storageStatePath` 所在目录现在都在 machine 侧再卡一次
- **`storageStatePath` 限定目录**：只能读数据目录或系统临时目录里的文件，文件内容也要过 schema

### fix: 浏览器

- **storageState 的 cookie 现在能正确写入**：`expires` 经过 gRPC（int64）到 machine 时变成了字符串，CDP 因此拒绝整批 cookie（Chrome 158 实测：一批里只要有一个 `expires` 是字符串，整批都不写入）；现在在入口归一成数字，`-1` / `0` 视为会话 cookie
- **新开页面继承会话时区**：之前只有主页设了时区，客户端自己 `Target.createTarget` 开的页面是 UTC（#64）
- **`/ws/connect` 的 `sharedUserData=false` 现在真的是 false**：之前 `z.coerce.boolean()` 把 `"false"` 也当成 true；参数不合法时回 400 而不是 500
- **viewer 文件浏览器能列出子目录了**：`browseDir` 以前只读顶层的 `path`，而 viewer 发的是 `data.path`，所以每次都只列出根目录

### refactor: 入参校验全部改用 Zod

外部输入进系统的每一个边界现在都有 schema：HTTP 的 body / query / params / headers、WebSocket 消息、gRPC 请求、环境变量、SDK 入参。路由请求侧的 JSON Schema 全部由 Zod 派生，`request.body as Xxx` 这类只有编译期作用的断言已清零。

调用方可能感知到的变化：

- **资源 ID 的格式**：会话 `:id` 必须是 uuid，机器 `:id` 只允许字母、数字和 `-` `_`，用户 `:id` 必须是正整数；格式不对直接 400（以前会带着非法字符串去查库，再回 404）
- **`PUT /api/users/me`**：`webhook_url` 只接受 http(s) 地址、最长 255；`email` 必须是合法邮箱；空串表示清空（落库为 null）
- **`PUT /api/users/me/password`**：新密码要求 8~100 位且含大小写字母和数字，与管理员创建用户的规则一致
- **`POST /api/sessions/:id/upload-url`**：`downloadTimeout` 限定 1000~600000 毫秒（与 machine 侧一致，以前超出范围要到 machine 才被拒）
- **`POST /api/machines/cleanup`**：`daysThreshold` 限定 1~365
- **文件上传**：大小以真实字节数为准（不再信任客户端自报的 `Content-Length`），超限回 400（以前是 500）；`cleanup-temp` 的 `hours` 限定 1~720；`upload-session` 的 `sessionId` 必须是 uuid；文件名不能为空、最长 255。`upload-temp` / `upload-session` 不限扩展名（它们的用途就是把任意文件喂给网页的文件输入框），危险扩展名黑名单只对管理员专用、公开托管的 `/api/files/upload` 生效
- **管理后台 JSON API**（`/api/admin/*`）：`page` / `limit` 小于 1 回 400；批量操作的 ID 列表限 1~100 个（会话 500 个）；`refresh-status` 的 `sessionIds` 必填；日期必须是真实存在的日期
- **管理后台页面**：query / params 不合法时 flash 原因并重定向（以前是 `NaN` 进 SQL 或 `Invalid Date`）
- **`/viewer`、demo、CDP 兼容端点**：会话 id 必须是 uuid
- **会话列表的 `status` 参数**：model 不支持按状态过滤，这个参数一直不生效；本次保持不生效也不报错

安全相关的校验：

- **gRPC 入口**：manager 侧的 Register / LaunchBrowser / CloseBrowser / GetMachineStatus 和 machine 侧的 CloseBrowser / TransferFile / DownloadAndInjectFile / InjectFile 都在入口校验，非法回 `INVALID_ARGUMENT`；machine 上报的心跳和会话状态先过 schema，不合法的消息记日志并忽略（其中 `duration` 直接进计费）
- **`InjectFile` 限定目录**：`machine_file_path` 必须落在 machine 的临时目录内，否则等于借 machine 读任意文件
- **machine `/events` WebSocket**：入站消息先过 schema（热路径的鼠标 / 按键消息不合法就忽略，控制类消息回 `Invalid message`）；`fileId`、`sessionId` 不能带路径分隔符；`browseDir` / `getThumbnail` 由字符串前缀判断改为根目录包含性判断并复查真实路径（之前 `/tmp-evil`、指向 `/etc` 的软链接都能绕过）；`cleanupSessionFiles` 递归删除前先校验 session id；分片上传必须按顺序、累计不超过声明的大小
- **`navigate` 只放行 `http:` / `https:` / `about:blank`**：以前任意字符串都会交给浏览器打开，包括 `file://`（能读到 machine 本地文件）和 `chrome://` 页面
- **webhook**：发送前只放行 http(s) 地址（`file://`、`gopher://` 这类协议不再由服务端请求）
- **webhook 目标地址校验（防 SSRF）**：`webhook_url` 现在只能指向公网地址。服务端发送前会解析主机名，解析结果里只要有一个不是公网地址（`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`100.64.0.0/10`、`169.254.0.0/16`、组播 / 保留段，以及 IPv6 的回环 / ULA / 链路本地 / IPv4 映射地址）就拒绝发送；之前可以把地址填成 `http://127.0.0.1:3000/api/admin/...` 或云元数据 `http://169.254.169.254/...`，让服务端替自己去请求
  - 连接用的是校验时解析出的地址，不被 DNS 重绑定绕过；重定向不再自动跟随：307 / 308 最多跟 3 跳且每一跳重新校验，301 / 302 / 303 直接失败（事件错误里写明跳到了哪里，请改用最终地址）
  - 被拒绝的事件按发送失败处理（重试次数与其它失败一致，由 `WEBHOOK_MAX_DELIVERY_ATTEMPTS` 控制，默认 5 次），错误原因在 webhook 事件记录里能看到
  - webhook 消费者部署在内网时，设置 `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true` 关闭这项校验
  - 环境变量：新增 `WEBHOOK_ALLOW_PRIVATE_NETWORKS`（manager，默认不设置）

环境变量：

- 数字型变量（端口、超时、池大小等）在启动时校验，`PORT=abc` 这类以前静默变成 `NaN` 的写法现在直接启动失败，报错里带上变量名
- 新纳入校验：`DB_FILENAME`、`SESSION_TIMEOUT`、`LOG_LEVEL`、`TZ`、`DEMO_MAX_SESSIONS`、`DEMO_IDLE_TIMEOUT`（manager）；`MACHINE_HEALTH_PORT`、`MACHINE_HEALTH_HOST`、`DATA_DIR`、`MACHINE_ID`、`MACHINE_NAME`、`MANAGER_HOST`、`CHROME_PATH`、`MACHINE_IP`（machine）
- `MANAGER_HOST` 必须是 `host:port`（如 `manager:50051`），不带端口的写法会启动失败
- 生产环境的 `JWT_SECRET` 不足 32 位时启动即失败（以前启动只检查有没有设置）；WebSocket 代理侧的 `getJwtSecret` 也补上了同样的长度检查（以前这一处会用短密钥签发）
- **机器端只配自己的环境变量也能启动**：日志工具改为直接读 `LOG_LEVEL`，不再经管理端配置取值——那条 import 链会把管理端的 `ADMIN_PASSWORD` / `JWT_SECRET` 校验带进机器端进程，裸机部署（systemd / launchd）会被挡在启动阶段。Docker 部署因为 compose 把两边的变量都传进了机器容器才没暴露。另加两条测试守住这条边界：一条走 import 图，一条用子进程真实启动（#73）

### fix: 工具链

- **git 钩子在 `sh -e` 下静默退出**：husky 实际用 `sh -e` 执行钩子，原来的依赖自检在没装 nvm 的环境里会让钩子不打印任何提示就以 exit 1 退出（提交 / 推送被挡住却看不到原因）。公共函数抽到 `.husky/hook-common.sh`，两个钩子的测试也改为用 `sh -e` 执行
- **`pnpm typecheck`**：统一入口，一次检查生产代码、测试、脚本三套 tsconfig；CI 和 git 钩子改为类型检查，不再每次提交都跑完整构建
- **ESLint**：TypeScript 文件里被 `@typescript-eslint` 接管的 `no-unused-vars` 规则关闭，重复的告警从 1334 条降到 1045 条

## v1.0.0 (2025-01-15)

初始正式发布。

### feat: 核心功能

- **多用户管理系统**：完整的 JWT 认证 + API Key 鉴权，支持 `admin`/`user` 双角色 RBAC
- **Session 完整生命周期管理**：创建 → 分配 → 连接 → 释放，状态机驱动
- **分布式机器节点**：gRPC 通信协议，机器自动注册/心跳/摘除
- **WebSocket CDP 代理**：原生 `http-proxy` 实现，支持新会话建立和已有会话重连
- **积分计费系统**：按分钟计费（1积分/分钟），5秒间隔自动检测，积分不足自动关停会话
- **文件上传系统**：双重机制 - 标准上传（管理服务器中转） + 分布式上传（WebSocket 直传机器）
- **Client SDK**：TypeScript 封装，支持 `createAndConnect`、`uploadFile`、`screenshot` 等方法
- **Viewer 页面**：WebSocket 桥接，实时查看浏览器画面和事件流
- **RESTful API**：基于 Fastify v5，Zod Schema 验证，Swagger 文档 + Scalar API Reference
- **数据库支持**：SQLite（开发）/ MySQL 8.0+（生产），Knex.js ORM

### feat: 浏览器管理

- **Puppeteer + puppeteer-extra-stealth**：浏览器自动化 + 反检测指纹注入
- **指纹管理**：基于 `fingerprint-generator` + `fingerprint-injector`，支持动态 User-Agent
- **共享/独立用户数据**：`sharedUserData` 模式保持登录状态，独立模式会话隔离
- **浏览器进程守护**：异常断开自动清理，超时进程 SIGKILL 兜底
- **Viewport/时区/语言自定义**：精细化模拟配置
- **代理支持**：`proxy-chain` 匿名化代理，支持 `proxyBypass`

### feat: 安全加固

- **密码加密**：bcryptjs 哈希存储，支持从 SHA-256 自动迁移
- **Helmet 安全头**：`@fastify/helmet` 防常见 Web 攻击
- **速率限制**：`@fastify/rate-limit` 防暴力破解
- **CORS 配置**：`@fastify/cors` 可控跨域策略
- **日志脱敏**：API Key 自动替换为 `***REDACTED***`
- **输入验证**：Zod Schema 全覆盖，拒绝无效请求

### feat: 运维

- **Docker 支持**：多阶段构建镜像，docker-compose 编排
- **健康检查**：HTTP `/health` 端点，机器状态监控
- **优雅关闭**：SIGINT/SIGTERM 处理，资源自动释放
- **定时清理**：6小时清理过期上传文件，1小时清理过期临时文件
- **环境变量配置**：`dotenv` 加载，开发/生产环境分离

### refactor

- 分离 Session Model 为独立模块（`src/models/session/`）
- 提取 Puppeteer 配置为独立模块（`src/machine/session_handlers/puppeteer-config.ts`）
- 提取剪贴板常量为独立模块（`src/machine/session_handlers/clipboard-constants.ts`）
- 内聚事件处理逻辑到独立 handler 文件

### fix

- 修复 WebSocket 代理中的 Origin 验证逻辑，支持生产环境所有域名
- 修复浏览器启动超时后的孤儿进程清理
- 修复文件上传注入到 iframe 场景
- 修复共享数据会话冲突提示
- 修复机器启动时负载不均衡问题
- 修复 session release 后用户数据目录残留

### perf

- 优化 Builder 模式构建参数，减少验证轮次
- 优化内存存储（memoryStore）查询性能
- 优化 WebSocket 心跳检测机制，减少无效连接
- 优化积分监控批量处理，使用事务一次性更新

### docs

- 完整的中文文档站点（VitePress）
- API 参考文档（REST + WebSocket）
- Client SDK 使用指南
- 部署指南（Docker + 手动 + 环境变量）
- 架构说明文档
- 配置说明文档

### chore

- 迁移到 pnpm workspace 管理依赖
- 配置 ESLint + Prettier + Husky 提交前检查
- Vitest 单元测试框架
- Playwright E2E 测试框架
- 依赖安全审计（pnpm overrides）

---

## v0.9.0 (2024-11-20)

Beta 版本。

### feat

- 初始 MVC 架构实现：Controller → Service → Model 三层
- Fastify 基础框架搭建，插件化路由注册
- 用户注册/登录/API Key 基础功能
- 基本 Session CRUD 操作
- 机器注册/心跳/列表
- 基础积分扣除逻辑（不含定时监控）
- 基础文件上传功能
- HTML 模板页面（EJS）

### fix

- 修复 Fastify 类型定义兼容性问题
- 修复数据库迁移在 SQLite 下的执行顺序
- 修复密码验证的编码问题

### refactor

- 从单一文件重构为模块化目录结构
- 分离路由定义和控制器逻辑

### docs

- README 基础说明
- API 基础文档

---

## v0.1.0 (2024-09-01)

项目初始化。

### feat

- 项目骨架搭建（TypeScript + Node.js）
- 依赖管理体系（pnpm）
- 基础开发配置（tsconfig, eslint）
- Playwright 集成验证 POC

---

::: tip 版本号说明
版本号遵循 [SemVer](https://semver.org/) 规范：`主版本.次版本.修订号`
- 主版本：不兼容的 API 修改
- 次版本：向下兼容的功能新增
- 修订号：向下兼容的问题修正
:::
