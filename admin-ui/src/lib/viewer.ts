/** 远程查看器的地址：在管理端的静态路径下，不在单页应用前缀内；带 autoConnect=1 自动连接 */
export function viewerUrl(sessionId: string): string {
  return `/chrome-viewer/index.html?sessionId=${encodeURIComponent(sessionId)}&autoConnect=1`;
}

/** 「打开查看器」的统一入口：新标签页，不带 opener */
export function openViewer(sessionId: string): void {
  window.open(viewerUrl(sessionId), '_blank', 'noopener,noreferrer');
}
