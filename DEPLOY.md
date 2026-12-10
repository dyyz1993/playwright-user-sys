# 部署指南

本文档是 Playwright User Sys 的统一部署入口，涵盖 Docker 部署和裸机快速部署两种方式。

## 方案对比

| 维度 | Docker 部署（推荐） | 裸机部署 |
|------|-------------------|---------|
| 适用场景 | 生产环境、多机器集群 | 单机试用、资源受限、已有 Node 环境 |
| 系统依赖 | 无需手动安装（镜像已打包） | 需手动安装 libnss3/libatk 等 20+ 个库 |
| 部署速度 | 拉取镜像即用 | 一键脚本 ~5 分钟 |
| 升级方式 | `docker compose pull && up -d` | `git pull && pnpm build && systemctl restart` |
| 浏览器管理 | 宿主机 Chrome 只读挂载 | 系统安装的 Chrome |
| 进程管理 | Docker Compose 自动重启 | systemd 托管 |

---

## 方式一：裸机一键部署（3 分钟）

### 快速开始

```bash
# 一条命令搞定（自动检测发行版，安装 Node + pnpm + Chrome + 系统依赖 + 代码 + 构建）
sudo bash scripts/install.sh
```

脚本支持以下参数：

```bash
# 手动指定发行版（ubuntu | debian | centos | rhel | rocky | fedora）
sudo bash scripts/install.sh --distro=ubuntu

# 自定义安装目录
sudo bash scripts/install.sh --install-dir=/opt/playwright-user-sys

# 已有 Chrome，跳过安装
sudo bash scripts/install.sh --skip-chrome

# 从指定仓库克隆
sudo bash scripts/install.sh --repo-url=https://your-repo.git
```

### 安装后配置

```bash
# 1. 编辑环境变量（数据库、JWT 密钥、管理员密码等）
vi /opt/playwright-user-sys/.env

# 2. 数据库：不需要手动跑迁移，管理端首次启动时自动建表、建索引并创建管理员账号

# 3. 使用 systemd 托管（生产推荐）
cp scripts/playwright-manager.service /etc/systemd/system/
cp scripts/playwright-machine.service  /etc/systemd/system/

# 编辑其中的路径和用户
vi /etc/systemd/system/playwright-manager.service

systemctl daemon-reload
systemctl enable --now playwright-manager
# 如需机器服务
systemctl enable --now playwright-machine

# 4. 验证
curl http://localhost:3000/health
```

> 详细步骤见 [手动部署文档](./website/deploy/manual.md)

---

## 方式二：Docker 部署

```bash
# 使用生产编排（1 Manager + 2 Machines）
cd docker
cp .env.example .env   # 编辑配置
docker compose -f docker-compose.prod.yml up -d
```

> 详细步骤见 [Docker 部署文档](./website/deploy/docker.md)

---

## 系统要求

### 支持的 Linux 发行版

| 发行版 | 包管理器 | 支持状态 |
|--------|---------|---------|
| Ubuntu 20.04+ | apt | ✅ 完全支持 |
| Debian 11+ | apt | ✅ 完全支持 |
| CentOS 8+ / RHEL 8+ | dnf | ✅ 完全支持 |
| Rocky Linux 8+ | dnf | ✅ 完全支持 |
| Fedora 35+ | dnf | ✅ 完全支持 |
| Amazon Linux 2 | yum | ✅ 完全支持 |

### 软件版本要求

| 组件 | 最低版本 | 推荐版本 |
|------|---------|---------|
| Node.js | 20 | 20 LTS |
| pnpm | 10 | 10.8+ |
| MySQL（生产） | 8.0 | 8.0 |
| Google Chrome | 最新稳定版 | 最新稳定版 |

### 硬件要求

| 资源 | 最低 | 推荐 |
|------|------|------|
| CPU | 2 核 | 4 核+ |
| 内存 | 2 GB | 4 GB+ |
| 磁盘 | 5 GB | 10 GB+ |

---

## 磁盘占用说明

### 首次部署固定占用

| 组件 | 大小 | 说明 |
|------|------|------|
| 代码 + 依赖 + 构建产物 | ~450 MB | `pnpm install --prod` 后 |
| Google Chrome | ~300 MB | 系统安装，单份共享 |
| 系统依赖库 | ~200 MB | libnss3/Xvfb/字体等 |
| **合计** | **~1 GB** | |

> Docker 部署首次占用更大（~2.5-3 GB），因为包含完整基础镜像和 X11 依赖。

### 运行时持续增长的数据

以下数据随使用增长，系统已内置自动清理：

| 数据目录 | 清理策略 | 配置项 |
|---------|---------|--------|
| `data/screenshots/` | 超过 7 天自动删除 | `SCREENSHOT_MAX_AGE_DAYS` |
| `data/user-data/**/sessions/` | 孤儿目录（崩溃残留）超过 24 小时自动删除 | `ORPHAN_USERDATA_MAX_AGE_HOURS` |
| `data/user-data/**/shared/` | 超过 30 天自动删除 | `SHARED_CLEANUP_AGE_DAYS` |
| `logs/*.log` | 超过 30 天自动删除 | `LOG_RETENTION_DAYS` |
| `data/temp/` | 超过 24 小时自动删除 | 已有 |
| `data/uploads/` | 超过 7 天自动删除 | 已有 |

清理频率：
- 截图/孤儿 user-data/temp：每 1 小时（Machine 端）
- 共享 user-data：每 24 小时（Manager 端）
- 日志：每天凌晨轮转时清理

---

## 端口说明

| 服务 | 端口 | 环境变量 | 说明 |
|------|------|---------|------|
| Manager HTTP API | 3000 | `PORT` | REST API + Web 界面 |
| Manager gRPC | 50051 | `GRPC_PORT` | 与 Machine 通信 |
| Machine gRPC | 50052 | `MACHINE_GRPC_PORT` | 每台 Machine 递增 |
| Machine WebSocket 代理 | 8082 | `PROXY_PORT` | 浏览器远程控制，每台递增 |
| Machine 健康检查 | 9100 | `MACHINE_HEALTH_PORT` | HTTP 健康端点 |

> **关于 PROXY_PORT**：Machine 端默认 8082（实际 WebSocket 代理端口）。Manager 端代码中有一个独立的 `PROXY_PORT` 默认 8081，仅用于管理后台（/admin/）机器详情页的端口展示，两者是不同服务的端口，非 bug。

---

## 多机器集群部署

### Docker 方式

编辑 `docker/docker-compose.prod.yml`，复制 machine-1 服务段为 machine-3，修改端口：

```yaml
machine-3:
  image: ghcr.io/dyyz1993/playwright-user-sys-machine:latest
  ports:
    - "50054:50052"   # gRPC
    - "8084:8082"     # WebSocket 代理
  environment:
    - MACHINE_ID=machine-3
  # ... 其他配置同 machine-1
```

### 裸机方式

为每台 Machine 复制 systemd 服务，修改 `MACHINE_ID` 和端口：

```bash
# 在 .env 中设置
MACHINE_ID=machine-2
MACHINE_GRPC_PORT=50053
PROXY_PORT=8083
```

---

## 云端浏览器（兜底容量）

本地机器满了或不可用时，可以让机器端不在本机开浏览器，而是经 CDP 去连第三方的云浏览器（Cloudflare Browser Rendering、Hyperbrowser、Kernel、Browserbase，只要对方给 CDP 地址就能接）。做法是再跑一个「云端网关」：它和普通机器用**同一个镜像**，区别只是配置了远程浏览器后端，自己不跑浏览器，所以几乎不占 CPU 和内存。管理端把它当成一台机器，默认放在「兜底」档——主力、扩容都满（或不可用）时才会派过去；没打开「允许使用云端浏览器」的账号永远不会用到云端。

### 1. 配置文件

环境变量 `REMOTE_BROWSERS_CONFIG` 指向一个 JSON 文件。不设这个变量、或者文件不存在，这个功能就是关闭的，机器端的行为和以前一样。文件里只写凭据的**环境变量名**，密钥本身放在容器（或服务）的环境变量里，不会进日志：

```json
{
  "providers": [
    { "name": "cf-free", "kind": "cloudflare", "accountIdEnv": "CF_ACCOUNT_ID", "apiTokenEnv": "CF_API_TOKEN",
      "maxConcurrent": 1, "keepAliveMs": 600000, "dailyBudgetMinutes": 9 },
    { "name": "hb-free", "kind": "hyperbrowser", "apiKeyEnv": "HYPERBROWSER_API_KEY",
      "maxConcurrent": 1, "maxSessionSeconds": 600 }
  ]
}
```

| 字段 | 必填 | 说明 |
|------|------|------|
| `name` | 是 | 这家的名字。同一个文件里不能重名；流水、统计里按它区分 |
| `kind` | 是 | `cloudflare` / `hyperbrowser` / `kernel` / `browserbase` / `static-ws`（`static-ws` 是给自建浏览器的，填 `wsEndpointEnv`）。`browserless` 目前不支持，写上去启动时会直接报错 |
| `accountIdEnv` / `apiTokenEnv` / `apiKeyEnv` | 是 | 凭据所在的环境变量名。取不到值的 provider 会被跳过并打一条 warn；一个可用的都没有，功能保持关闭 |
| `maxConcurrent` | 是 | 这家允许的并发浏览器数，按厂商套餐填。网关上报的并发上限是 `MAX_SESSIONS` 和各家 `maxConcurrent` 之和里较小的那个 |
| `maxSessionSeconds` | 否 | 单个会话的时长上限，默认 600。带 keepAlive 的厂商不会因为客户端断开就停，必须有上限 |
| `keepAliveMs` | 否 | cloudflare / kernel 的保活间隔，兜住厂商的空闲回收 |
| `dailyBudgetMinutes` | 否 | 这家每天最多用多少分钟（UTC 零点重置）。到了就不再往这家派新会话，适合给免费额度设上限 |
| `region` | 否 | browserbase / hyperbrowser 的会话区域，不填走厂商默认 |

配置写错（JSON 解析失败、重名、`kind` 不认识、缺必填字段、`maxConcurrent` 小于 1）时机器端**启动失败**并打出具体是哪一项，不会带着半截配置上线。

### 2. 启动网关（Docker）

把 `docker-compose.prod.yml` 里 machine-1 的服务段整段复制一份，改成下面这样（镜像、数据卷、其余环境变量都和 machine-1 一样；网关不启动本地浏览器，用不到 Chrome）：

```yaml
  cloud-gateway-1:
    image: ghcr.io/dyyz1993/playwright-user-sys-machine:${IMAGE_TAG:-latest}
    container_name: playwright-cloud-gateway-1
    restart: always
    ports:
      - "8086:8082"      # 客户端经这个端口连云端浏览器，和别的 machine 错开
    env_file:
      - .env.cloud        # 云端厂商的凭据，权限 600，不要进仓库
    environment:
      # ……和 machine-1 相同的那些（MANAGER_HOST、GRPC_AUTH_SECRET、JWT_SECRET 等）……
      - MACHINE_ID=cloud-gateway-1
      - MACHINE_NAME=cloud-gateway-1
      - MAX_SESSIONS=${MAX_SESSIONS}
      - REMOTE_BROWSERS_CONFIG=/app/config/remote-browsers.json
    volumes:
      - ./config/remote-browsers.json:/app/config/remote-browsers.json:ro
    depends_on:
      - manager
```

`.env.cloud`（换成自己的值）：

```
CF_ACCOUNT_ID=...
CF_API_TOKEN=...
HYPERBROWSER_API_KEY=...
```

启动后看日志里的 `远程浏览器后端已启用: cf-free(cloudflare, 并发上限 1), hb-free(hyperbrowser, 并发上限 1)`，再打开管理后台的「机器」页，网关应该在线、类型是「云端」。

**顺序**：先把管理端升到支持云端的版本，再启动网关。旧版管理端不认识网关上报的字段，不会把它当兜底档。

### 3. 管理端要做的三件事

1. **机器页**：确认网关的档位是「兜底」（默认就是；也可以改成主力或扩容）。
2. **用户页**：编辑用户，打开「允许使用云端浏览器」。不打开的账号永远用不到云端，本地满了照旧报「并发已满」。
3. **云端浏览器页**：看哪些会话是兜底的、各家用了多少额度、按什么价目估算的费用，以及和厂商账单对账。

### 4. 限制

- **有些会话只走本地**：带代理、共享登录态或登录态文件的会话不会被派到云端（浏览器目录和登录态文件在机器本地盘上），只找本地机器；本地满了照旧报「并发已满」。
- **云端会话不支持本机文件上传 / 下载**。
- **长会话不稳定**：厂商会回收会话（发版、到时长上限），连接一断会话就结束，结束原因记为 `remote_disconnected`。云端适合短会话兜底。
- **免费额度很小**：以厂商当前公布的为准（2026-12：Cloudflare 免费档每天 10 分钟；Hyperbrowser 免费档每月 5,000 credits、1 个并发）。所以默认兜底，不建议当主力。
- **网络**：网关所在的主机要能直连厂商的 API 和 WebSocket 地址；机器端目前不支持给这些连接配代理。
- **启动比本地慢**：云端会话创建要 6～12 秒（本地 2 秒左右）。
- **云端会话的截图是 WebP**：`screenshot_url` 以 `.webp` 结尾（本地会话仍是 `.jpeg`）。网关到厂商的下行链路慢（实测只有几 KB/s），WebP 尺寸不变、字节约为 jpeg80 的一半，质量可用 `REMOTE_SCREENSHOT_QUALITY` 调（默认 50，机器端环境变量）。配套地，管理端截图接口等新图的上限云端单独一档：`REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS`（默认 20000 毫秒，实测云端慢的时候 12～23 秒才存下新图）；本地会话仍是 `SCREENSHOT_WAIT_TIMEOUT_MS`（默认 8000 毫秒）。
- **画面帧率看链路**：实时画面是网关从云端浏览器取帧、再转给客户端的，帧率取决于网关到厂商的那一段链路。云端会话的起点码率比本地低（quality 40、最宽 1024，自适应回升也不越过这一档）。实测 Hyperbrowser 免费档 8 秒只有 1～3 帧（每帧约 30 KB），同一条连接上传大消息也慢（100 KB 约 2.5 秒）。跑自动化（小消息往返 200～300 毫秒）没问题，盯着画面看会嫌卡；换厂商前先拿实时画面看一眼。

---

## 故障排查

详见 [故障排查文档](./website/guide/troubleshooting.md)

### 常见问题

**Chrome 启动失败：缺少系统库**

```bash
# Ubuntu/Debian
sudo apt-get install -y libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
  libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxext6 libxfixes3 \
  libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2

# 或使用 Playwright 自动安装
npx playwright install-deps chromium
```

**端口被占用**

```bash
# 检查端口占用
lsof -i :3000
lsof -i :8082
```

**数据库连接失败**

```bash
# 检查 MySQL 连接
mysql -u playwright -p -h localhost playwright_user_sys
```

---

## 更多文档

- [环境变量参考](./website/deploy/environment-variables.md)
- [Docker 部署详情](./website/deploy/docker.md)
- [手动部署详情](./website/deploy/manual.md)
- [故障排查](./website/guide/troubleshooting.md)
