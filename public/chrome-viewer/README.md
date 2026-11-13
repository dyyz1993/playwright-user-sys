# Chrome 风格远程浏览器

这是一个零运行时依赖的 DIY 界面示例，直接使用 /ws/{sessionId}/stream 和
/ws/{sessionId}/events，不加载 browser-viewer.js。

## 启动

manager 已内置静态目录：

1. 启动 manager 和 machine。
2. 创建真实浏览器会话。
3. 访问 /chrome-viewer/index.html。

URL 参数支持：sessionId、token、wsHost、autoConnect=1。

示例：

    /chrome-viewer/index.html?sessionId=ID&token=TOKEN&wsHost=localhost:3000&autoConnect=1

不要把长期凭据留在浏览器历史或共享链接里。

## 功能矩阵

| 能力 | 状态 | 说明 |
|---|---|---|
| 双 WebSocket 连接 | 支持 | 画面和控制通道独立展示状态。 |
| 手动断开 / 重连 | 支持 | 意外断开后显示重连入口；本界面不做无限自动重连。 |
| 远端标签列表 / 新建 / 切换 / 关闭 | 支持 | 由服务端 tabList 和 tab 命令驱动。 |
| 远端选区复制 / 剪切 | 支持 | 服务端读取选区并写入远端剪贴板，再回推本地。 |
| 单标签页关闭失败提示 | 支持 | 展示服务端 response.error。 |
| 后退 / 前进 / 刷新 / 首页 | 支持 | 首页使用 about:blank。 |
| Omnibox | 支持 | 自动补 HTTPS；空格或无点号内容转为 Google 搜索。 |
| 画面渲染 | 支持 | WebP / JPEG / PNG magic bytes，保留最新帧。 |
| 鼠标 / 滚轮 | 支持 | 按 natural size 和 object-fit contain 信箱换算。 |
| 隐藏输入桥 | 支持 | 普通文本、Enter、Backspace、Delete、方向键、Escape、Tab、F5。 |
| 中文 IME | 支持 | compositionend 后整段发送。 |
| Ctrl+C / X / A / F5 | 支持 | 在输入桥聚焦时转发；复制/剪切按钮使用远端选区命令。 |
| Ctrl+V 粘贴 | 支持 | 读取本地 Clipboard API 后发送 paste。 |
| 可见输入面板 | 支持 | 插入或先 Ctrl+A 替换。 |
| 本地缩放 / 全屏 | 支持 | 50%-200%，Ctrl+滚轮或按钮。 |
| FPS / 流量 / 画面尺寸 / URL | 支持 | 状态栏展示。 |
| 画质心跳 | 支持 | 每 2 秒发送 streamStats。 |
| 下载管理 | 不支持 | 现有协议没有下载进度/管理 API。 |
| 页面内查找 | 支持 | 本地查找栏驱动远端文本节点搜索；Enter 下一个，Shift+Enter 上一个。 |
| 真实书签同步 | 不支持 | 现有协议没有持久化书签存储。 |

## 手动验收建议

1. URL 参数自动连接，状态栏两个通道都为绿色。
2. 发送标签页列表，确认 active 样式、标题、关闭按钮和加号。
3. 在画面中心、四角和留白区点击，远端落点必须准确，留白不发送坐标。
4. 点击远端输入框后输入英文、中文、Enter 和 Backspace。
5. 远端选中文字后复制/剪切，确认本地剪贴板；粘贴中文和多行文本。
6. 用 Ctrl+滚轮缩放 50%、100%、200%，确认坐标仍准确。
7. 断开一条通道，确认错误提示和重连按钮。

## 已知边界

- 服务端没有只读模式；拿到连接凭据即拥有完整控制权。
- 本地剪贴板 API 需要浏览器权限和 secure context。
- response 关联依赖服务端回传 requestId。
