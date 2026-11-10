import { describe, it, expect, vi } from 'vitest';
import { createTargetHandler } from '@machine/browser-target-handlers.js';

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

function createPage() {
  return {
    on: vi.fn(),
    isClosed: vi.fn(() => false),
    url: vi.fn(() => 'https://example.com'),
    evaluateOnNewDocument: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => undefined),
    exposeFunction: vi.fn(async () => undefined),
    createCDPSession: vi.fn(async () => ({ send: vi.fn(async () => undefined) })),
  };
}

describe('new-tab remote cursor propagation', () => {
  it('reads the runtime cursor state when each page target is created', async () => {
    let cursorEnabled = false;
    const firstPage = createPage();
    const secondPage = createPage();
    const readCursorState = vi.fn(() => cursorEnabled);
    const handler = createTargetHandler('session-id', null, readCursorState);

    await handler({ type: () => 'page', url: () => 'https://example.com', page: async () => firstPage } as never);
    cursorEnabled = true;
    await handler({ type: () => 'page', url: () => 'https://example.com', page: async () => secondPage } as never);

    expect(readCursorState).toHaveBeenCalledTimes(2);
    expect(readCursorState.mock.results.map((result) => result.value)).toEqual([false, true]);
    const injectedStates = [
      ...firstPage.evaluateOnNewDocument.mock.calls,
      ...secondPage.evaluateOnNewDocument.mock.calls,
    ]
      .filter((call) => typeof call[1] === 'boolean')
      .map((call) => call[1]);
    expect(injectedStates).toEqual([false, true]);
  });
});
