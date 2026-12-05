# WebSocket API

系统提供两种 WebSocket 连接模式。

## 模式一：CDP 直连

通过 WebSocket 代理直接连接浏览器 CDP（Chrome DevTools Protocol）。

```
ws://<host>:8082/ws/connect?apiKey=<API_KEY>
```

**流程：**

```
客户端                   机器服务                 浏览器
  │                        │                       │
  │── WS Connect ────────► │                       │
  │                        │── 创建浏览器实例 ────► │
  │                        │◄── CDP Endpoint ───── │
  │◄── Proxy URL ──────── │                       │
  │── CDP WebSocket ─────► │ ── 代理转发 ────────► │
  │                        │                       │
```

**连接示例：**

```javascript
const { chromium } = require('playwright');

// 通过 CDP 直连
const browser = await chromium.connectOverCDP(
  'ws://localhost:8082/ws/connect?apiKey=my-api-key'
);

const page = await browser.newPage();
await page.goto('https://example.com');
console.log(await page.title());

await browser.close();
```

## 模式二：会话模式

通过管理服务器分配的会话 ID 连接。

```
ws://<host>:3000/ws/connect?sessionId=<SESSION_ID>&token=<JWT_TOKEN>
```

**流程：**

```
客户端                 管理服务器                 机器服务
  │                        │                        │
  │── API 创建会话 ──────► │                        │
  │                        │── gRPC 分配实例 ──────►│
  │◄── 会话信息 ────────── │◄── Endpoint ────────── │
  │                        │                        │
  │── WS Connect ────────► │── 代理 WebSocket ────► │
  │◄── 双向 CDP 转发 ──── │◄── 双向转发 ────────── │
  │                        │                        │
  │── API 释放会话 ──────► │                        │
  │                        │── gRPC 释放实例 ──────►│
```

## 协议细节

### 消息格式

WebSocket 消息以二进制帧传输 CDP 协议数据，格式为 **WebSocket 二进制消息**。

### 连接状态

| 状态 | 说明 |
|------|------|
| `connecting` | 正在建立连接 |
| `connected` | CDP 连接已建立 |
| `disconnected` | 连接已断开 |
| `error` | 连接出错 |

### 心跳与空闲回收

服务端**不发送** WebSocket ping 帧。管理端代理每 30 秒检查一次：客户端连续 60 秒没有发来任何数据（连 pong 都没有），就释放这个连接占用的并发计数。socket 不会被关，会话也不会被结算，之后照常可以收发。

会话是否还在用由机器端判断：客户端连续 `SESSION_ACTIVITY_TIMEOUT`（默认 30 分钟）没有发来 CDP 数据消息，浏览器才会被关闭，会话结算为 `expired`。**WebSocket 的 ping / pong 不算数据消息**，只维持心跳、不发指令的连接一样会被回收；一有消息就重新计时。资源紧张时，空闲超过 `SESSION_IDLE_RECLAIM_MIN_MS`（默认 5 分钟）的会话还可能被提前回收，空闲最久的先来（详见[环境变量](../deploy/environment-variables.md)）。

## 握手失败

握手阶段的错误直接用 HTTP 状态码拒绝连接，响应体是原因（纯文本）：

| HTTP 状态码 | 响应体 | 什么时候 |
|------------|--------|----------|
| `400` | 具体的字段错误 / `Missing sessionId or apiKey` | 连接参数不合法，或者两个参数都没带 |
| `401` | `Invalid API Key` / `Missing authentication` / `Invalid token` / `User not found` | apiKey 或 token 无效 |
| `403` | `Forbidden` /（空） | 会话不属于当前用户，或者 `Origin` 不在允许列表里 |
| `404` | `Session not found` | 会话不存在（可能已被释放） |
| `410` | `Session is not active` | 会话已经结束（`expired` 等），需要重新创建 |
| `500` | `No machine assigned` /（空） | 服务端出错 |
| `503` | 见下 | 暂时不可用，稍后重试 |

`503` 有三种：`Machine not found`（会话所在的机器已经不在线）、`Max connections reached`（管理端的 WebSocket 连接数达到上限），以及带着 apiKey 直连时所有机器并发已满 / 都过载 / 都在熔断冷却——这一种会带 `Retry-After` 响应头（秒）。

## 使用 Playwright 连接

### connectOverCDP （推荐）

```typescript
import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP(
  'ws://localhost:8082/ws/connect?apiKey=xxx'
);
```

### connect （传统方式）

```typescript
import { chromium } from 'playwright';

const browser = await chromium.connect(
  'ws://localhost:3000/ws/connect?sessionId=xxx&token=yyy'
);
```
