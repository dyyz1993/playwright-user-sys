import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// React 19 的 act 环境开关：testing-library 在渲染与事件里用 act，不设的话每次都会告警
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// jsdom 没有 ResizeObserver：Radix 的 Switch（用户编辑表单的「允许使用云端浏览器」开关）挂载时要量尺寸
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (!globalThis.ResizeObserver) {
  Object.assign(globalThis, { ResizeObserver: ResizeObserverStub });
}

afterEach(() => {
  cleanup();
});
