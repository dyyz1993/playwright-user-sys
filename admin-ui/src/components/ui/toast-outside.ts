/**
 * 给模态对话框 / 抽屉的 Content 用（onPointerDownOutside）：点到 Toast 上的按钮不算「点了对话框外面」。
 * Radix 的模态打开期间把 <body> 设成 pointer-events: none，Toaster 要加回 pointer-events: auto 按钮才点得动（06 第 5.5 节）；
 * 但只改 Toaster 的话，这个点击会走 onPointerDownOutside 把对话框关掉（2026-12-07 实测）。事件目标在 Toast 容器里就阻止默认行为。
 */
export function ignoreToastOutside(event: {
  detail: { originalEvent: { target: EventTarget | null } };
  preventDefault(): void;
}): void {
  const target = event.detail.originalEvent.target;
  const toaster = document.querySelector('[data-sonner-toaster]');
  if (target instanceof Node && toaster?.contains(target)) {
    event.preventDefault();
  }
}
