# DIY Remote Viewer Example

这是一个零构建、零运行时依赖的远程控制示例页面。它只使用浏览器原生 WebSocket、Blob、URL.createObjectURL 和 DOM API，直接对接现有 /stream 与 /events 通道；页面不加载内置 browser-viewer.js，也不引入框架或图标库。

## 交付内容

- index.html：自定义连接、画面、导航、标签页、剪贴板、键盘和状态界面。
- app.js：双 WebSocket 客户端、最新二进制帧渲染、信箱坐标映射、控制消息发送和协议日志。

## 启动与查看

1. 按项目现有方式启动 manager 与 machine，例如分别使用 pnpm dev:server 和 pnpm dev:machine。
2. 通过现有 API 或 SDK 创建一个真实浏览器会话，取得 sessionId、JWT token 或 apiKey。
3. 在仓库根目录用任意静态文件服务托管该目录；例如：

    python3 -m http.server 4173

4. 打开 http://localhost:4173/examples/diy-viewer/index.html。
5. 填写 sessionId、token / apiKey 和 wsHost（本地 manager 通常是 localhost:3000），点击连接。

示例页也可以直接用 file:// 打开，再把 wsHost 指向 manager 地址。用 HTTP 托管更接近真实集成环境。

## URL 参数

| 参数 | 说明 |
| --- | --- |
| sessionId | 预填远端浏览器会话 ID。 |
| token | 预填 JWT token 或 apiKey。 |
| wsHost | 预填 WebSocket host，例如 localhost:3000、ws://localhost:3000 或 wss://example.com。 |
| autoConnect=1 | 页面加载且必填字段存在时自动连接。 |

示例 URL：

    http://localhost:4173/examples/diy-viewer/index.html?sessionId=SESSION_ID&token=API_KEY&wsHost=localhost:3000&autoConnect=1

没有 URL 参数时，wsHost 默认使用当前站点 host；file:// 下回退为 localhost:3000。

## 支持的协议消息

服务端消息分发与响应格式见 src/machine/session_handlers/events-handler.ts 和 events-helpers.ts；鼠标、键盘、导航、标签页与画面处理见同目录及相邻的 events-mouse.ts、events-tab.ts、stream.handler.ts。

示例当前发送：

- 导航：navigate、goBack、goForward、reload。
- 鼠标：mousemove、mousedown、mouseup、click、wheel。
- 键盘：keydown、keyup；显式“发送按键”会按服务端映射组合发送。
- 粘贴：{ type: "paste", data: { text } }。
- 标签页：{ type: "tab", action: "list" | "create" | "switch" | "close", tabId? }。
- 画质反馈：每 2 秒发送 { type: "streamStats", stats: { fps, kbps, renderMs, bufferedBytes } }。

示例当前消费：

- 画面：二进制 WebP/JPEG/PNG 帧和文本 streamAdapted、sessionEnded。
- 控制通道：configSync、tabList、response、navigationChanged、clipboard、sessionEnded 与校准相关通知。

本示例在控制消息里发送 requestId；服务端 response 会原样回传该值，用于把并发命令的响应一一对应。旧协议客户端可以继续不发送 requestId。

## 手动验收步骤

1. 打开页面，确认顶部有 DIY EXAMPLE 标识，并确认加载的脚本只有本目录 app.js。
2. 输入真实会话信息后连接；控制通道和画面通道都应显示“已连接”。
3. 画面应显示远端页面，状态区显示 naturalWidth × naturalHeight、FPS 和 KB/s。
4. 用地址栏打开 example.com，观察远端画面和 URL 同步。
5. 依次点击后退、前进、刷新；画面和控制日志不报错。
6. 缩放窗口，使画面出现上下或左右留白，然后分别点击画面中心、角落、滑块或输入框；远端落点必须与本地目标一致。
7. 滚动远端长页面，方向和距离应正确；bufferedBytes 变化后画质反馈每 2 秒发送。
8. 点击远端输入框，先在远端复制文本，观察“远端复制内容”更新，再复制到本地。
9. 在本页面输入中文或英文，点击远端输入框后发送粘贴，确认文本完整、顺序正确。
10. 新建标签页，切换、关闭标签页；列表、active 状态和画面目标应同步。
11. 在画面上点击获得焦点后发送普通字母、Enter、Backspace；再用控件测试 Shift+a。
12. 断开或结束远端会话，页面应显示通道关闭或会话结束，不保留僵尸画面。

## 安全注意事项

- token/apiKey 仅用于连接现有 manager WebSocket；示例不会把它发送到第三个地址。
- URL 参数便于本地调试，但浏览器历史、代理日志和屏幕共享可能保留 token。不要在生产页面用 URL 携带长期凭据。
- 当前 WS 鉴权通过后就是完整控制权限；示例没有实现只读或受限控制模式。
- 静态托管地址与 wsHost 可以不同源，因此浏览器会建立跨源 WebSocket。生产集成应使用可信 TLS 地址，并避免把示例页直接暴露到公网。
- 服务端认证和会话归属校验仍在 src/services/websocket-proxy/viewer-bridge.ts；不要为了示例放宽鉴权。
